"""Exercise historical run selection and the start-permission deadline in Chromium."""
import os
from datetime import datetime
from time import sleep
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def open_room(browser, base):
    alias = "history-run-" + uuid4().hex[:15]
    endpoint = f"{base}/api/v1/rooms/{alias}"
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    reviewer = browser.new_context(viewport={"width": 1360, "height": 900}, timezone_id="UTC").new_page()
    participant = browser.new_context().new_page()

    response = reviewer.request.post(
        f"{base}/api/v1/rooms", data={"alias": alias, "display_name": "Alex"}, headers=headers
    )
    assert response.status == 201, response.status
    reviewer.goto(f"{base}/r/{alias}")
    participant.goto(f"{base}/r/{alias}")
    participant.get_by_label("Display name").fill("Sam")
    with participant.expect_response(
        lambda response: response.url == endpoint + "/clients"
        and response.request.method == "POST"
        and response.ok
    ) as registration:
        participant.get_by_role("button", name="Join room", exact=True).click()
    for page in (reviewer, participant):
        expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)

    reviewer.get_by_role("button", name="Room actions").click()
    execution = reviewer.get_by_role("switch", name="Code execution")
    expect(execution).not_to_be_checked()
    execution.press("Space")
    expect(execution).to_be_checked()
    execution.press("Escape")
    return reviewer, participant, endpoint, headers, registration.value.json()


def test_history(browser, base):
    reviewer, participant, endpoint, headers, _ = open_room(browser, base)
    try:
        editor = participant.get_by_label("Code editor")
        editor.fill("print('first')")
        participant.get_by_role("button", name="Run", exact=True).click()
        stdout = reviewer.get_by_label("Standard output")
        expect(stdout).to_have_text("first", timeout=25000)

        editor.fill("print('final')")
        expect(reviewer.get_by_label("Code editor")).to_have_text("print('final')")
        expect(participant.get_by_text("Synced", exact=True)).to_be_visible()
        expect(stdout).to_have_text("first")

        history = reviewer.get_by_role("complementary", name="Room history")
        if not history.is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        history.get_by_role("button", name="Refresh", exact=True).click()
        card = history.get_by_role("button", name="Run ·", exact=False)
        expect(card).to_have_count(1)
        historical_code = reviewer.get_by_label("Historical code")
        output = reviewer.get_by_label("Output", exact=True)
        final = history.get_by_role("button", name="Final", exact=True)

        timeline = reviewer.get_by_role("region", name="History timeline")
        expect(timeline).to_be_visible()
        metric = timeline.get_by_role("button", name="Code size", exact=True)
        tooltip = timeline.get_by_role("tooltip")
        metric.hover()
        expect(tooltip).to_have_text("Edit activity")
        expect(metric).to_have_attribute("aria-pressed", "false")
        metric.click()
        expect(timeline.get_by_role("img", name="Document size by time")).to_be_visible()
        expect(metric).to_have_attribute("aria-pressed", "true")
        expect(tooltip).to_have_text("Code size")
        metric.press("Escape")
        expect(tooltip).to_have_count(0)
        metric.press("Space")
        expect(timeline.get_by_role("img", name="Characters edited by time")).to_be_visible()
        assert timeline.bounding_box()["y"] < reviewer.get_by_text("main.py", exact=True).bounding_box()["y"]
        expect(history.locator('[aria-pressed="true"].history-event')).to_have_count(0)
        legend = timeline.get_by_role("button", name="Timeline legend")
        legend.focus()
        legend.press("Space")
        expect(legend).to_have_attribute("aria-expanded", "true")
        expect(timeline.get_by_role("definition").filter(has_text="Room connection lost")).to_be_visible()
        history.get_by_role("slider", name="History detail").focus()
        expect(legend).to_have_attribute("aria-expanded", "false")
        reviewer.get_by_role("button", name="Hide output", exact=True).click()
        expect(stdout).to_have_count(0)
        reviewer.get_by_role("button", name="Show output", exact=False).click()
        expect(stdout).to_have_text("first")

        def select_run():
            card.click()
            expect(historical_code).to_have_text("print('first')")
            expect(stdout).to_have_text("first")
            expect(card).to_have_attribute("aria-pressed", "true")

        select_run()
        history.get_by_role("slider", name="History detail").focus()
        history.get_by_role("slider", name="History detail").press("End")
        expect(history.get_by_role("slider", name="History detail")).to_have_attribute("aria-valuetext", "Revisions")
        expect(historical_code).to_have_text("print('first')")
        history.get_by_role("button", name="Add note", exact=True).click()
        history.get_by_label("Add note", exact=False).fill("Initial review note")
        history.get_by_role("button", name="Save note", exact=True).click()
        expect(history.get_by_text("Initial review note", exact=True)).to_be_visible()
        filter_bar = history.get_by_role("group", name="History filters")
        filter_bar.get_by_role("button", name="Notes", exact=True).click()
        expect(card).to_have_count(0)
        expect(history.get_by_text("Initial review note", exact=True)).to_be_visible()
        filter_bar.get_by_role("button", name="All", exact=True).click()
        expect(card).to_have_count(1)
        history.get_by_role("button", name="Play", exact=True).click()
        expect(output).to_have_count(0)
        expect(reviewer.get_by_text("· Read-only", exact=False)).to_be_visible()
        expect(card).to_have_attribute("aria-pressed", "false")
        select_run()

        with participant.expect_response(
            lambda response: response.url == endpoint + "/document"
            and response.request.method == "PATCH" and response.ok
        ):
            participant.get_by_label("Syntax language").select_option("javascript")
        assert reviewer.request.post(endpoint + "/close", headers=headers).ok
        expect(historical_code).to_have_text("print('final')")
        expect(final).to_have_count(0)
        history.get_by_role("button", name="Diff", exact=True).click()
        diff = history.get_by_role("region", name="Revision diff")
        diff.get_by_label("From").fill("0")
        diff.get_by_role("button", name="Compare", exact=True).click()
        expect(diff.locator("pre .insert")).to_have_text("print('final')")
        expect(stdout, "Closing must clear the previously selected run's stdout").to_have_count(0)
        expect(output).to_have_count(0)
        expect(card).to_have_attribute("aria-pressed", "false")

        select_run()
        final.click()
        expect(historical_code).to_have_text("print('final')")
        expect(output).to_have_count(0)
        expect(card).to_have_attribute("aria-pressed", "false")
        expect(participant.get_by_text("This room has ended.", exact=True)).to_be_visible()
        expect(history.get_by_role("button", name="Add note", exact=True)).to_have_count(0)
        select_run()
        history.get_by_role("button", name="Hide history", exact=True).click()
        last_version = reviewer.get_by_role("button", name="Last Version", exact=True)
        expect(last_version).to_be_visible()
        last_version.click()
        expect(historical_code).to_have_text("print('final')")
        expect(reviewer.get_by_text("main.js", exact=True)).to_be_visible()
        expect(reviewer.get_by_role("button", name="History", exact=True)).to_be_focused()
        historical_code.press("Tab")
        expect(historical_code).not_to_be_focused()
        historical_code.press("Shift+Tab")
        expect(historical_code).not_to_be_focused()
        expect(historical_code).to_have_text("print('final')")
        expect(reviewer.locator(".recording-notice")).to_have_count(0)
        expect(last_version).to_have_count(0)
        expect(output).to_have_count(0)
        grant = reviewer.request.post(endpoint + "/reviewer-links", headers=headers)
        assert grant.ok, grant.status
        second = browser.new_context(
            viewport={"width": 390, "height": 844}, timezone_id="Europe/Moscow"
        ).new_page()
        try:
            exchange = second.request.post(endpoint + "/reviewer", headers=headers, data={
                "secret": grant.json()["reviewer_secret"],
                "display_name": "Second reviewer",
            })
            assert exchange.ok, exchange.status
            second.goto(reviewer.url)
            second_history = second.get_by_role("complementary", name="Room history")
            if not second_history.is_visible():
                second.get_by_role("button", name="History", exact=True).click()
            second_timeline = second.get_by_role("region", name="History timeline")
            expect(second_timeline).to_be_visible()
            axis = ".axis > time:not(.internal)"
            original = timeline.locator(axis).all_text_contents()
            localized = second_timeline.locator(axis).all_text_contents()
            assert localized != original, (original, localized)
            server_range = reviewer.request.get(endpoint + "/history/analytics").json()
            stamps = [server_range["range_start_at"], server_range["range_end_at"]]
            expected = second.evaluate(
                """stamps => stamps.map(stamp => new Intl.DateTimeFormat('en-GB', {
                  hour: '2-digit', minute: '2-digit'
                }).format(new Date(stamp)))""", stamps,
            )
            assert localized == expected, (localized, expected)
            expect(second_history.get_by_role("button", name="Final", exact=True)).to_have_count(0)
            second_history.get_by_role("button", name="Edit note", exact=True).click()
            second_history.get_by_label("Edit note", exact=False).fill("Reviewed after close")
            second_history.get_by_role("button", name="Save note", exact=True).click()
            expect(second_history.get_by_text("Reviewed after close", exact=True)).to_be_visible()
        finally:
            second.context.close()
        print("history_run OK: close, historical re-selection and Final", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()



def test_live_review(browser, base):
    reviewer, participant, endpoint, headers, registration = open_room(browser, base)
    try:
        timeline = reviewer.get_by_role("region", name="History timeline")
        clock = timeline.get_by_label("Interview duration")
        expect(clock).not_to_have_text("00:00:00", timeout=6000)
        elapsed = clock.inner_text()
        expect(clock).not_to_have_text(elapsed, timeout=3000)
        history = reviewer.get_by_role("complementary", name="Room history")
        if not history.is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        participant.get_by_label("Code editor").fill("print('live')")
        item = history.get_by_text("Sam · Episode", exact=True)
        expect(item).to_be_visible(timeout=8000)
        expect(timeline.get_by_text("No recorded edits.")).to_have_count(0)
        item.click()
        expect(reviewer.get_by_label("Historical code")).to_have_text("print('live')")
        expect(history.get_by_role("slider", name="Playback time")).to_be_visible()
        expect(timeline.get_by_role("slider", name="Timeline revision")).to_be_visible()
        if registration.get("report_context"):
            for sequence, unfocused in ((100, False), (101, True)):
                response = participant.request.post(endpoint + "/review-context", headers=headers, data={
                    "client_id": registration["client_id"], "sequence": sequence, "window_unfocused": unfocused,
                })
                assert response.ok, response.status
        participant.get_by_label("Code editor").fill("print('second')")
        expect(participant.get_by_text("Synced", exact=True)).to_be_visible()
        expect(reviewer.get_by_label("Historical code")).to_have_text("print('live')")
        history.get_by_role("button", name="Live", exact=True).click()
        expect(reviewer.get_by_label("Code editor")).to_have_text("print('second')")
        expect(history.get_by_role("slider", name="Playback time")).to_have_count(0)
        expect(timeline.get_by_role("slider", name="Timeline revision")).to_have_count(0)
        expect(history.get_by_role("button", name="Live", exact=True)).to_have_count(0)
        if registration.get("report_context"):
            reviewer.set_viewport_size({"width": 390, "height": 844})
            bar = timeline.get_by_role("button", name="Sam · Window unfocused", exact=False).last
            expect(bar).to_have_text("Sam")
            bar.hover()
            tip = timeline.get_by_role("tooltip")
            expect(tip).to_contain_text("Sam · Window unfocused")
            box = tip.bounding_box()
            assert 0 <= box["x"] and box["x"] + box["width"] <= 390, box
            reviewer.mouse.move(0, 0)
            expect(timeline.get_by_role("tooltip")).to_have_count(0)
            bar.focus()
            expect(timeline.get_by_role("tooltip")).to_contain_text("Ongoing")
            bar.press("Escape")
            expect(timeline.get_by_role("tooltip")).to_have_count(0)
        history.get_by_role("slider", name="History detail").press("End")
        older = history.get_by_role("button", name="Revision 1 · Sam", exact=False).last
        older.click()
        expect(reviewer.get_by_label("Historical code")).to_be_visible()
        hide = history.get_by_role("button", name="Hide history", exact=True)
        assert hide.inner_text() == ""
        hide.press("Space")
        expect(reviewer.get_by_role("button", name="History", exact=True)).to_be_focused()
        expect(history).to_have_count(0)
        last_version = reviewer.get_by_role("button", name="Last Version", exact=True)
        expect(last_version).to_be_visible()
        last_version.click()
        live_editor = reviewer.get_by_label("Code editor")
        expect(live_editor).to_have_text("print('second')")
        expect(reviewer.get_by_role("button", name="History", exact=True)).to_be_focused()
        expect(reviewer.locator(".recording-notice")).to_have_count(0)
        expect(last_version).to_have_count(0)
        line = live_editor.locator(".cm-line")
        live_editor.press("Tab")
        expect(line).to_have_js_property("textContent", "    print('second')")
        expect(participant.get_by_label("Code editor").locator(".cm-line")).to_have_js_property(
            "textContent", "    print('second')"
        )
        live_editor.press("Shift+Tab")
        expect(line).to_have_js_property("textContent", "print('second')")
        expect(participant.get_by_label("Code editor").locator(".cm-line")).to_have_js_property(
            "textContent", "print('second')"
        )
        print("history_run OK: candidate clock, automatic history and Live controls", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_live_note(browser, base):
    reviewer, participant, endpoint, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        timeline = reviewer.get_by_role("region", name="History timeline")
        add_note = timeline.get_by_role("button", name="Add note", exact=True)
        expect(history.get_by_role("button", name="Live", exact=True)).to_have_count(0)
        expect(participant.get_by_role("button", name="Add note", exact=True)).to_have_count(0)
        add_note.click()
        draft = history.get_by_label("Add note · Live")
        expect(draft).to_be_focused()
        text = "Candidate moved to the harder version"
        draft.fill(text)
        history.get_by_role("button", name="Hide history", exact=True).click()
        reviewer.get_by_role("button", name="History", exact=True).click()
        expect(draft).to_have_value(text)
        expect(history.get_by_role("button", name="Save note", exact=True)).to_be_enabled()
        with reviewer.expect_response(lambda r: r.url == endpoint + "/history/notes") as result:
            draft.press("Enter")
        assert result.value.status == 201, result.value.text()
        note = result.value.json()
        assert note["revision"] == 0
        assert note["anchor_at"] == note["recorded_at"]
        expect(history.get_by_text(text, exact=True)).to_be_visible()
        expect(timeline.get_by_role("button", name="Review note · " + text)).to_be_visible()
        expect(reviewer.get_by_label("Code editor")).to_be_editable()
        expect(history.get_by_role("button", name="Live", exact=True)).to_have_count(0)
        history.get_by_role("button", name="Hide history", exact=True).click()
        reviewer.route("**/history/analytics*", lambda route: route.fulfill(status=503))
        reviewer.get_by_role("button", name="History", exact=True).click()
        expect(history.get_by_text(text, exact=True)).to_be_visible()
        expect(history.get_by_text("Unavailable: Timeline", exact=False)).to_be_visible()
        expect(history.get_by_role("button", name="Add note", exact=True)).to_be_visible()
        print("history_run OK: live note before first edit and draft survives hiding history", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_paged_playback(browser, base):
    reviewer, participant, _, _, _ = open_room(browser, base)
    try:
        editor = participant.get_by_label("Code editor")
        editor.press_sequentially("x" * 105)
        expect(reviewer.get_by_label("Code editor")).to_have_text("x" * 105)
        history = reviewer.get_by_role("complementary", name="Room history")
        history.get_by_role("slider", name="History detail").press("End")
        history.get_by_role("button", name="Load more", exact=True).click()
        oldest = history.get_by_role("button", name="Revision 6 · Sam", exact=False)
        expect(oldest).to_be_visible()
        editor.press_sequentially("y")
        expect(history.get_by_role("button", name="Revision 106 · Sam", exact=False)).to_be_visible()
        expect(oldest).to_be_visible()
        history.get_by_role("button", name="Revision 104 · Sam", exact=False).click()
        historical = reviewer.get_by_label("Historical code")
        expect(historical).to_have_text("x" * 104)
        expect(history.get_by_role("slider", name="Playback time")).to_have_attribute("aria-valuetext", "Revision 104")
        with reviewer.expect_request(lambda request: "/history/revisions/" in request.url) as first:
            history.get_by_role("button", name="Play", exact=True).click()
        assert first.value.url.endswith("/104")
        expect(historical).to_have_text("x" * 105 + "y")
        print("history_run OK: Live page depth and playback beyond the first page", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_late_permission(browser, base):
    reviewer, participant, endpoint, _, _ = open_room(browser, base)
    try:
        # Count actual execute messages sent to the sandbox, including any
        # execution that might never publish a result to the server.
        participant.evaluate("""() => {
          window.runExecutions = 0;
          const postMessage = MessagePort.prototype.postMessage;
          MessagePort.prototype.postMessage = function (message, ...args) {
            if (message?.type === 'execute') window.runExecutions++;
            return postMessage.call(this, message, ...args);
          };
        }""")
        terminal_posts = []

        def observe_request(request):
            if (request.method == "POST" and request.url.startswith(endpoint + "/runs/")
                    and request.url.endswith(("/finish", "/stop"))):
                terminal_posts.append(request.url.rsplit("/", 1)[-1])

        participant.on("request", observe_request)
        deadline = None
        run_id = None

        def delay_permission(route):
            nonlocal deadline, run_id
            response = route.fetch()
            assert response.ok, response.status
            permission = response.json()
            run_id = permission["run_id"]
            deadline = datetime.fromisoformat(permission["deadline"])
            # Hold the successful response. The final state is awaited via the UI.
            sleep(1.3)
            route.fulfill(response=response)

        participant.route(endpoint + "/runs", delay_permission, times=1)
        participant.get_by_label("Code editor").fill("print('on time')")
        run = participant.get_by_role("button", name="Run", exact=True)
        run.click()
        expect(participant.get_by_text("Your run: Run permission arrived too late.", exact=False)).to_be_visible(timeout=25000)
        expect(run).to_be_disabled()
        for page in (reviewer, participant):
            expect(page.get_by_text("Interrupted", exact=True)).to_be_visible(timeout=12000)
            expect(page.get_by_label("Standard output")).to_have_count(0)
        assert participant.evaluate("window.runExecutions") == 0
        assert terminal_posts == []

        archive = reviewer.request.get(endpoint + "/history/export")
        assert archive.ok, archive.status
        finishes = [
            event for event in archive.json()["events"] if event["type"] == "execution.finished"
        ]
        assert len(finishes) == 1
        finish = finishes[0]
        assert finish["payload"]["run_id"] == run_id
        assert finish["payload"]["status"] == "interrupted"
        assert datetime.fromisoformat(finish["recorded_at"]) >= deadline

        expect(run).to_be_enabled()
        run.click()
        expect(reviewer.get_by_label("Standard output")).to_have_text("on time", timeout=25000)
        assert participant.evaluate("window.runExecutions") == 1
        print("history_run OK: late permission, server interruption and successful retry", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


if __name__ == "__main__":
    base = os.environ["BASE_URL"].rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_live_review(browser, base)
        test_live_note(browser, base)
        test_paged_playback(browser, base)
        test_history(browser, base)
        test_late_permission(browser, base)
