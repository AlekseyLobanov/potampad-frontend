"""Check that execution and edit authors survive a disconnect and a fresh session."""
import os
import re
from time import sleep
from uuid import uuid4

from execution import configure_transport, observe_execution, observed_delivery
from history_run import open_room
from playwright.sync_api import expect, sync_playwright
from polling import roster
from river import wait_synced


class TransportBrowser:
    def __init__(self, browser, reviewer_mode, author_mode):
        self.browser = browser
        self.reviewer_mode = reviewer_mode
        self.initial_modes = iter((reviewer_mode, author_mode))
        self.modes = {}
        self.observed = {}
        self.setup_errors = []

    def new_context(self, **options):
        context = self.browser.new_context(**options)
        mode = next(self.initial_modes, self.reviewer_mode)
        configure_transport(context, mode)

        def setup(page):
            self.modes[page] = mode
            self.observed[page] = set()
            try:
                observe_execution(page, mode, self.observed[page])
            except Exception as error:
                self.setup_errors.append(error)

        context.on("page", setup)
        return context

    def assert_setup_succeeded(self):
        if self.setup_errors:
            raise AssertionError("Could not observe the configured transport") from self.setup_errors[0]


def history_panel(page):
    panel = page.get_by_role("complementary", name="Room history")
    show = page.get_by_role("button", name="History", exact=True)
    expect(panel.or_(show)).to_be_visible(timeout=15000)
    if show.is_visible():
        show.click()
    panel.get_by_role("button", name="Refresh", exact=True).click()
    return panel


def expect_final_code(page, text):
    expect(page.get_by_text("Closed", exact=True)).to_be_visible()
    visible_editor = page.locator('[aria-label="Historical code"]:visible, [aria-label="Code editor"]:visible')
    expect(visible_editor).to_have_text(text)
    expect(page.get_by_role("button", name="Final", exact=True)).to_have_count(0)


def check_history(page):
    panel = history_panel(page)
    card = panel.get_by_role("button", name=re.compile(r"^Run · Sam"))
    expect(card).to_have_count(1)
    expect(panel.get_by_role("button", name=re.compile(r"^(In progress · Sam|Sam · )"))).to_have_count(1)
    card.click()
    expect(page.locator(".run-author")).to_have_text("Sam")
    expect(page.get_by_label("Standard output")).to_have_text("authorship")


def test_departure(browser, base):
    reviewer, participant, endpoint, headers, _ = open_room(browser, base)
    try:
        path = reviewer.url
        grant = reviewer.request.post(endpoint + "/reviewer-links", headers=headers)
        assert grant.ok, grant.status
        secret = grant.json()["reviewer_secret"]
        participant.get_by_label("Code editor").fill("print('authorship')")
        participant.get_by_role("button", name="Run", exact=True).click()
        expect(reviewer.get_by_label("Standard output")).to_have_text("authorship", timeout=25000)
        live_author = reviewer.locator(".run-author")
        expect(live_author).to_have_text("Sam")
        expect(participant.locator(".run-author")).to_have_text("Sam")
        for page in (reviewer, participant):
            observed_delivery(page, browser.modes[page], browser.observed[page])
        online = reviewer.get_by_label("Online participants").locator('[title="Sam"]')
        expect(online).to_have_count(1)
        roster(reviewer, endpoint, ["Alex", "Sam"], 2)
        timeout = 30000
        if browser.modes[participant] == "http":
            settings = reviewer.request.get(endpoint + "/settings")
            assert settings.ok
            timeout = settings.json()["presence"]["ttl_ms"] + 5000
        participant.context.close()
        expect(online).to_have_count(0, timeout=timeout)
        roster(reviewer, endpoint, ["Alex"], 1)
        expect(live_author).to_have_text("Sam")
        check_history(reviewer)
        reviewer.reload()
        check_history(reviewer)
        check_fresh_reviewer(browser, path, endpoint, headers, secret)
        assert reviewer.request.post(endpoint + "/close", headers=headers).ok
        expect_final_code(reviewer, "print('authorship')")
        check_history(reviewer)
        check_fresh_reviewer(browser, path, endpoint, headers, secret, closed=True)
    finally:
        reviewer.context.close()


def check_fresh_reviewer(browser, path, endpoint, headers, secret, closed=False):
    context = browser.new_context(viewport={"width": 1360, "height": 900})
    try:
        page = context.new_page()
        response = page.request.post(
            endpoint + "/reviewer", data={"secret": secret, "display_name": "Late reviewer"}, headers=headers
        )
        assert response.ok, response.status
        page.goto(path)
        if closed:
            expect(page.get_by_text("Closed", exact=True)).to_be_visible()
            expect(page.get_by_role("button", name="Final", exact=True)).to_have_count(0)
        check_history(page)
    finally:
        context.close()


def start_run(page, endpoint, headers, revision):
    boot = page.request.post(endpoint + "/clients", data={"protocol_version": 2}, headers=headers)
    assert boot.ok, boot.status
    state = boot.json()
    assert state["initial_revision"] == revision
    tab = state["client_id"]
    response = page.request.post(endpoint + "/runs", headers=headers, data={
        "request_id": str(uuid4()), "client_id": tab, "revision": revision,
        "event_seq": state["initial_event_seq"], "language": "python",
    })
    assert response.ok, response.status
    return tab, response.json()


def finish_run(page, endpoint, headers, run, label):
    tab, info = run
    response = page.request.post(endpoint + "/runs/" + info["run_id"] + "/finish", headers=headers, data={
        "request_id": str(uuid4()), "client_id": tab, "finish_token": info["finish_token"],
        "status": "completed", "stdout": label, "stderr": "", "duration_ms": 1,
    })
    assert response.ok, response.status


def rename(page, endpoint, headers, name):
    response = page.request.patch(endpoint + "/participant", data={"display_name": name}, headers=headers)
    assert response.ok, response.status


def check_run(page, card, name, stdout, text):
    card.click()
    expect(card).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_label("Historical code")).to_have_text(text)
    expect(page.get_by_label("Standard output")).to_have_text(stdout)
    expect(page.locator(".run-author")).to_have_text(name)


def test_same_revision(browser, base):
    reviewer, participant, endpoint, headers, _ = open_room(browser, base)
    new_name = "Casey <猫>"
    try:
        # Keep the first run in progress while the author changes their current name.
        first = start_run(participant, endpoint, headers, 0)
        expect(reviewer.locator(".run-author")).to_have_text("Sam")
        rename(participant, endpoint, headers, new_name)
        reviewer.reload()
        expect(reviewer.locator(".run-author")).to_have_text("Sam")
        finish_run(participant, endpoint, headers, first, "first")
        for page in (reviewer, participant):
            expect(page.get_by_label("Standard output")).to_have_text("first")
            expect(page.locator(".run-author")).to_have_text("Sam")
            observed_delivery(page, browser.modes[page], browser.observed[page])

        sleep(1.05)  # Existing room policy enforces a one-second interval.
        second = start_run(participant, endpoint, headers, 0)
        assert first[1]["run_id"] != second[1]["run_id"]
        finish_run(participant, endpoint, headers, second, "second")
        expect(reviewer.get_by_label("Standard output")).to_have_text("second")
        expect(reviewer.locator(".run-author")).to_have_text(new_name)

        participant.get_by_label("Code editor").fill("pass")
        wait_synced(participant, "pass")
        wait_synced(reviewer, "pass")
        rename(reviewer, endpoint, headers, new_name)
        reviewer.get_by_label("Code editor").press("End")
        reviewer.keyboard.insert_text(" # edited")
        wait_synced(reviewer, "pass # edited")
        sleep(1.05)
        third = start_run(reviewer, endpoint, headers, 2)
        finish_run(reviewer, endpoint, headers, third, "third")

        panel = history_panel(reviewer)
        first_card = panel.get_by_role("button", name=re.compile(r"^Run · Sam"))
        same_name_cards = panel.get_by_role("button", name=re.compile("^Run · " + re.escape(new_name)))
        expect(same_name_cards).to_have_count(2)
        check_run(reviewer, first_card, "Sam", "first", "")
        check_run(reviewer, same_name_cards.last, new_name, "second", "")
        check_run(reviewer, same_name_cards.first, new_name, "third", "pass # edited")

        feed = reviewer.request.get(endpoint + "/history/feed?kind=run")
        assert feed.ok, feed.status
        runs = [item["run"] for item in feed.json()["items"]]
        assert [run["revision"] for run in runs] == [0, 0, 2]
        sam, second_author, alex = (run["participant_id"] for run in runs)
        assert sam == second_author and sam != alex
        author_filter = panel.get_by_role("combobox", name=re.compile(r"^Author"))
        expect(author_filter.get_by_role("option", name=new_name, exact=True)).to_have_count(2)
        author_filter.select_option(sam)
        expect(same_name_cards).to_have_count(1)
        expect(first_card).to_have_count(1)
        author_filter.select_option(alex)
        expect(same_name_cards).to_have_count(1)
        expect(first_card).to_have_count(0)
        check_run(reviewer, same_name_cards, new_name, "third", "pass # edited")
        author_filter.select_option("")
        panel.get_by_role("button", name="Play", exact=True).click()
        expect(reviewer.get_by_label("Output", exact=True)).to_have_count(0)

        assert reviewer.request.post(endpoint + "/close", headers=headers).ok
        final = panel.get_by_role("button", name="Final", exact=True)
        expect_final_code(reviewer, "pass # edited")
        check_run(reviewer, first_card, "Sam", "first", "")
        check_run(reviewer, same_name_cards.last, new_name, "second", "")
        final.click()
        expect(reviewer.get_by_label("Historical code")).to_have_text("pass # edited")
        expect(reviewer.get_by_label("Output", exact=True)).to_have_count(0)
    finally:
        participant.context.close()
        reviewer.context.close()


if __name__ == "__main__":
    base = os.environ["BASE_URL"].rstrip("/")
    mode = os.environ.get("TRANSPORT", "ws")
    reviewer_mode, _, author_mode = mode.partition("-")
    with sync_playwright() as playwright:
        chromium = playwright.chromium.launch()
        if mode in ("ws", "http"):
            browser = TransportBrowser(chromium, reviewer_mode, author_mode or reviewer_mode)
            test_departure(browser, base)
            browser.assert_setup_succeeded()
            print(f"authors OK: {mode} departure, reload, late reviewer and closed room", flush=True)
        browser = TransportBrowser(chromium, reviewer_mode, author_mode or reviewer_mode)
        test_same_revision(browser, base)
        browser.assert_setup_succeeded()
        print(f"authors OK: {mode} active bootstrap, same revision, rename, ID filter, playback and Final", flush=True)
