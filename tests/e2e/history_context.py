"""Context priority, End Room and configurable polling on a disposable instance.

Run with BASE_URL, POTAMPAD_E2E_ADMIN_TOKEN and context_tracking_enabled=true.
"""
import os
import re
import time
import unittest
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


class HistoryContext(unittest.TestCase):
    def setUp(self):
        pw = sync_playwright().start()
        self.addCleanup(pw.stop)
        self.browser = pw.chromium.launch()
        self.addCleanup(self.browser.close)
        self.base = os.environ["BASE_URL"].rstrip("/")
        self.headers = {"Origin": self.base, "X-PotamPad-CSRF": "1"}

    def create_room(self):
        reviewer = self.browser.new_context(viewport={"width": 1360, "height": 900}).new_page()
        alias = "context-check-" + uuid4().hex[:12]
        response = reviewer.request.post(
            self.base + "/api/v1/rooms",
            data={"alias": alias, "display_name": "Reviewer"}, headers=self.headers,
        )
        self.assertEqual(response.status, 201)
        endpoint = self.base + "/api/v1/rooms/" + alias
        with reviewer.expect_response(lambda r: r.url == endpoint + "/clients" and r.request.method == "POST") as registered:
            reviewer.goto(self.base + "/r/" + alias)
        self.assertEqual(registered.value.status, 201)
        expect(reviewer.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
        return reviewer, endpoint, registered.value.json()

    def test_context_priority_and_end_room(self):
        reviewer, endpoint, policy = self.create_room()
        self.assertEqual(policy["settings"]["history"]["refresh_interval_ms"], 5000)
        participant = self.browser.new_context().new_page()
        participant.goto(reviewer.url)
        participant.get_by_label("Display name").fill("Candidate")
        with participant.expect_response(lambda r: r.url == endpoint + "/clients" and r.request.method == "POST") as registered:
            participant.get_by_role("button", name="Join room", exact=True).click()
        self.assertEqual(registered.value.status, 201)
        self.assertTrue(registered.value.json().get("report_context"), "Profile requires context_tracking_enabled=true")
        expect(participant.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
        participant.get_by_label("Code editor").fill("example")

        if not reviewer.get_by_role("complementary", name="Room history").is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        timeline = reviewer.get_by_role("region", name="History timeline")
        samples = []
        reviewer.on("request", lambda r: samples.append(time.monotonic()) if r.url == endpoint + "/session" else None)
        # Set known focus transitions, independent of the headless window manager.
        for focused in (True, False):
            participant.evaluate("""focused => {
              Object.defineProperty(document, 'hasFocus', {configurable:true, value:()=>focused});
              window.dispatchEvent(new Event(focused ? 'focus' : 'blur'));
            }""", focused)
            participant.wait_for_timeout(300)
        expect(timeline.locator("button.context:not(.connection)")).not_to_have_count(0, timeout=10000)
        reviewer.wait_for_timeout(11000)
        self.assertGreaterEqual(len(samples), 2)
        self.assertTrue(all(4.5 <= b - a <= 7 for a, b in zip(samples, samples[1:])), samples)

        participant.close()
        loss = timeline.locator("button.context.connection")
        expect(loss).to_have_count(1, timeout=15000)
        reviewer.wait_for_timeout(5500)
        gap = loss.bounding_box()
        for rect in timeline.locator("button.context:not(.connection)").evaluate_all(
            "elements => elements.map(e => ({left:e.getBoundingClientRect().left, right:e.getBoundingClientRect().right}))"
        ):
            self.assertLessEqual(rect["right"], gap["x"] + 8)
        before = gap["width"]
        self.assertGreater(before, 20)
        self.assertTrue(reviewer.request.post(endpoint + "/close", headers=self.headers).ok)
        expect(reviewer.get_by_label("Historical code")).to_have_text("example")
        expect(loss).to_have_count(1)
        self.assertGreaterEqual(loss.bounding_box()["width"], before * 0.8)
        exported = reviewer.request.get(endpoint + "/history/export").json()
        closed_at = exported["events"][-1]["payload"]["closed_at"]
        intervals = exported["review"]["intervals"]
        self.assertTrue(all(i["client_id"] for i in intervals))
        self.assertTrue(all(i["finished"] for i in intervals))
        gap_interval = next(i for i in intervals if i["kind"] == "room_connection_lost")
        self.assertEqual(gap_interval["ended_at"], closed_at)

    def test_refresh_setting_is_saved_and_projected_to_new_rooms(self):
        admin = self.browser.new_context().new_page()
        admin.goto(self.base + "/admin")
        admin.get_by_label("Administration token").fill(os.environ["POTAMPAD_E2E_ADMIN_TOKEN"])
        admin.get_by_role("button", name="Sign in", exact=True).click()
        admin.get_by_role("navigation", name="Administration", exact=True).get_by_role("button", name="Settings", exact=True).click()
        admin.get_by_role("navigation", name="Settings sections").get_by_role("button", name="History and analytics", exact=True).click()
        expect(admin.get_by_label("Track tab visibility and connection loss", exact=True)).to_be_checked()
        interval = admin.get_by_label("History and timeline refresh interval (ms)", exact=True)
        expect(interval).to_have_value("5000")
        interval.fill("7000")
        save = admin.get_by_role("button", name=re.compile(r"^Save (changes|settings)"))
        save.click()
        expect(save).to_be_disabled()
        try:
            reviewer, endpoint, policy = self.create_room()
            self.assertEqual(policy["settings"]["history"]["refresh_interval_ms"], 7000)
            self.assertTrue(reviewer.request.post(endpoint + "/close", headers=self.headers).ok)
        finally:
            admin.locator(".setting").filter(has=interval).get_by_role("button", name="Use configuration", exact=True).click()
            save.click()
            expect(save).to_be_disabled()


if __name__ == "__main__":
    unittest.main()
