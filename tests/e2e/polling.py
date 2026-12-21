"""Check that a polling observer resolves a live run author between heartbeats."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from execution import configure


def test_polling_observer(base):
    alias = "polling-" + uuid4().hex[:15]
    endpoint = f"{base}/api/v1/rooms/{alias}"
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        reviewer = browser.new_page()
        participant = browser.new_page()
        configure(reviewer, "http", set())

        created = reviewer.request.post(
            f"{base}/api/v1/rooms",
            data={"alias": alias, "display_name": "Alex"},
            headers=headers,
        )
        assert created.status == 201
        with reviewer.expect_response(
            lambda response: response.url == endpoint + "/presence"
            and response.request.method == "GET"
            and response.ok
        ):
            reviewer.goto(f"{base}/r/{alias}")
        expect(reviewer.get_by_text("Synced", exact=True)).to_be_visible()
        reviewer.get_by_role("button", name="Room actions").click()
        execution = reviewer.get_by_role("switch", name="Code execution")
        execution.press("Space")
        expect(execution).to_be_checked()
        execution.press("Escape")

        participant.goto(f"{base}/r/{alias}")
        participant.get_by_label("Display name").fill("Sam")
        participant.get_by_role("button", name="Join room", exact=True).click()
        run = participant.get_by_role("button", name="Run", exact=True)
        expect(run).to_be_enabled(timeout=15000)
        snapshot = reviewer.request.get(endpoint + "/presence")
        assert snapshot.ok
        assert {entry["display_name"] for entry in snapshot.json()["clients"]} == {"Sam"}

        # Omit Sam from the first observed snapshot to model a late publication.
        missed = []

        def delay_presence(route):
            if route.request.method != "GET" or missed:
                route.continue_()
                return
            missed.append(True)
            route.fulfill(json={"participant_count": 0, "clients": []})

        reviewer.route("**/api/v1/rooms/*/presence", delay_presence)
        participant.get_by_label("Code editor").fill("print('polling observer')")
        run.click()
        expect(reviewer.get_by_label("Standard output")).to_have_text(
            "polling observer", timeout=25000
        )
        expect(reviewer.get_by_label("Code editor")).to_have_text(
            "print('polling observer')"
        )
        expect(reviewer.locator(".run-author")).to_have_text("Sam")
        assert len(missed) == 1
        browser.close()
        print("polling observer OK", flush=True)


if __name__ == "__main__":
    test_polling_observer(os.environ["BASE_URL"].rstrip("/"))
