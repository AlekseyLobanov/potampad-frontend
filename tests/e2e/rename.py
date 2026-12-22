"""Verify current presence and event-time authorship after a participant renames."""
import os

from playwright.sync_api import expect, sync_playwright

from authors import TransportBrowser, history_panel, rename
from execution import configure, observed_delivery
from history_run import open_room
from polling import join


def snapshot(page, endpoint):
    response = page.request.get(endpoint + "/presence")
    assert response.ok, response.status
    return response.json()


def caret(page, name):
    return page.locator('.remote-caret').and_(page.locator(f'[data-label="{name}"]'))


def hold_snapshot(page):
    page.evaluate("""() => {
        const fetch = window.fetch;
        window.fetch = async (...args) => {
            const response = await fetch(...args);
            if (!window.releasePresence && String(args[0]).endsWith('/presence') &&
                (args[1]?.method ?? 'GET') === 'GET') {
                const stale = await response.clone().json();
                if (stale.clients.some(entry => entry.display_name === 'Sam')) {
                    response.json = async () => {
                        window.presenceBodyRead = true;
                        return stale;
                    };
                    await new Promise(resolve => { window.releasePresence = resolve; });
                }
            }
            return response;
        };
    }""")
    page.wait_for_function("() => typeof window.releasePresence === 'function'")


def release_snapshot(page):
    page.evaluate("""() => {
        const labels = () => document.querySelectorAll('.remote-caret[data-label="Casey"]').length;
        window.stalePresenceRendered = false;
        window.presenceObserver = new MutationObserver(() => {
            if (labels() !== 2) window.stalePresenceRendered = true;
        });
        window.presenceObserver.observe(document.querySelector('.cm-editor'), {
            subtree: true, childList: true, attributes: true,
        });
        window.releasePresence();
    }""")
    page.wait_for_function("() => window.presenceBodyRead === true", timeout=5000)
    assert not page.evaluate("""async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        window.presenceObserver.disconnect();
        return window.stalePresenceRendered;
    }""")


def test_rename(browser, base, observer_mode, author_mode):
    transports = TransportBrowser(browser, observer_mode, author_mode)
    observer, author, endpoint, headers, _ = open_room(transports, base)
    try:
        # A second tab shares Sam's session, while a second Sam joins independently.
        tab = author.context.new_page()
        tab.goto(author.url)
        namesake = observer.context.browser.new_page()
        try:
            configure(namesake, observer_mode, set())
            join(namesake, base, endpoint.rsplit("/", 1)[-1])
            for page in (tab, namesake):
                expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
            editor = author.get_by_label("Code editor")
            editor.fill("print('before')")
            author.get_by_role("button", name="Run", exact=True).click()
            expect(observer.get_by_label("Standard output")).to_have_text("before", timeout=25000)
            expect(observer.locator(".run-author")).to_have_text("Sam")
            for page in (observer, author, tab):
                observed_delivery(page, transports.modes[page], transports.observed[page])

            expect(observer.get_by_text("3 online", exact=True)).to_be_visible()
            expect(caret(observer, "Sam")).to_have_count(3, timeout=10000)
            before = snapshot(observer, endpoint)
            sam = {}
            for entry in before["clients"]:
                if entry["display_name"] == "Sam":
                    sam.setdefault(entry["participant_id"], set()).add(entry["client"]["client_id"])
            assert sorted(map(len, sam.values())) == [1, 2]
            target = next(participant for participant, ids in sam.items() if len(ids) == 2)

            if observer_mode == "http":
                hold_snapshot(observer)
            author.get_by_role("button", name="Change display name: Sam").click()
            author.get_by_label("Display name", exact=True).fill("Casey")
            author.get_by_role("button", name="Save", exact=True).click()
            for page in (author, tab):
                expect(page.get_by_role("button", name="Change display name: Casey")).to_be_visible()

            after = snapshot(observer, endpoint)
            names = {entry["client"]["client_id"]: entry["display_name"] for entry in after["clients"]}
            failures = []
            if any(names[client] != "Casey" for client in sam[target]):
                failures.append("GET /presence retained Sam")
            try:
                settings = observer.request.get(endpoint + "/settings")
                assert settings.ok
                heartbeat = settings.json()["presence"]["heartbeat_interval_ms"]
                expect(caret(observer, "Casey")).to_have_count(2, timeout=heartbeat + 5000)
            except AssertionError:
                failures.append("remote cursor retained Sam after waiting for heartbeat")
            assert not failures, ", ".join(failures)
            assert after["participant_count"] == 3 and len(after["clients"]) == 4
            expect(caret(observer, "Sam")).to_have_count(1)
            if observer_mode == "http":
                release_snapshot(observer)
                expect(caret(observer, "Casey")).to_have_count(2)
            online = observer.get_by_label("Online participants")
            expect(online.locator('[title="Casey"]')).to_have_count(1)
            expect(online.locator('[title="Sam"]')).to_have_count(1)
            expect(observer.locator(".run-author")).to_have_text("Sam")

            rejected = author.request.patch(endpoint + "/participant", headers=headers,
                                            data={"display_name": "bad\nname"})
            assert rejected.status == 400
            after_rejection = snapshot(observer, endpoint)
            assert after_rejection["participant_count"] == 3
            assert {entry["client"]["client_id"]: entry["display_name"]
                    for entry in after_rejection["clients"] if entry["participant_id"] == target} == dict.fromkeys(
                        sam[target], "Casey"
                    )

            editor.fill("print('after')")
            author.get_by_role("button", name="Run", exact=True).click()
            expect(observer.get_by_label("Standard output")).to_have_text("after", timeout=25000)
            expect(observer.locator(".run-author")).to_have_text("Casey")
            panel = history_panel(observer)
            expect(panel.get_by_role("button", name="Run · Sam", exact=False)).to_have_count(1)
            expect(panel.get_by_role("button", name="Run · Casey", exact=False)).to_have_count(1)
            feed = observer.request.get(endpoint + "/history/feed?kind=run")
            assert feed.ok
            runs = [item["run"] for item in feed.json()["items"]]
            assert [(run["participant_id"], run["author_display_name"]) for run in runs] == [
                (target, "Sam"), (target, "Casey")
            ]
            assert runs[0]["run_id"] != runs[1]["run_id"]
            groups = observer.request.get(endpoint + "/history/groups")
            assert groups.ok
            edit_groups = groups.json()["groups"]
            assert [(group["author"], group["author_display_name"]) for group in edit_groups] == [
                (target, "Sam"), (target, "Casey")
            ]

            rename(author, endpoint, headers, "Кейси 猫")
            expect(tab.get_by_role("button", name="Change display name: Кейси 猫")).to_be_visible()
            expect(caret(observer, "Кейси 猫")).to_have_count(2)
            tab.evaluate("window.dispatchEvent(new Event('offline'))")
            expect(tab.get_by_text("Reconnecting", exact=True)).to_be_visible()
            tab.evaluate("window.dispatchEvent(new Event('online'))")
            expect(tab.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
            expect(caret(observer, "Кейси 猫")).to_have_count(2, timeout=10000)
            expect(observer.get_by_text("3 online", exact=True)).to_be_visible()
            final = snapshot(observer, endpoint)
            assert final["participant_count"] == 3 and len(final["clients"]) == 4
            assert {entry["client"]["client_id"]: entry["display_name"] for entry in final["clients"]
                    if entry["participant_id"] == target} == dict.fromkeys(sam[target], "Кейси 猫")
        finally:
            namesake.context.close()
    finally:
        author.context.close()
        observer.context.close()
    transports.assert_setup_succeeded()


if __name__ == "__main__":
    base = os.environ["BASE_URL"].rstrip("/")
    modes = os.environ.get("TRANSPORT", "ws sse http http-ws").split()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for mode in modes:
            observer_mode, _, author_mode = mode.partition("-")
            test_rename(browser, base, observer_mode, author_mode or observer_mode)
            print(f"rename OK: {mode}", flush=True)
        browser.close()
