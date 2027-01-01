"""Live review under slow requests, large edit bursts and analytics failures."""
import os
import re
import time
import unittest
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

from playwright.sync_api import Error, expect, sync_playwright

from authors import finish_run, start_run
from timeline_geometry import assert_timeline_geometry
from history_run import open_room, release_history_response


class ReviewLive(unittest.TestCase):
    def setUp(self):
        playwright = sync_playwright().start()
        self.addCleanup(playwright.stop)
        browser = playwright.chromium.launch()
        self.addCleanup(browser.close)
        self.controlled_clock = self._testMethodName in (
            'test_metric_survives_live_update',
            'test_chart_and_playback_change_cuts_together',
            'test_returning_to_live_resumes_details_after_a_manual_selection',
            'test_hiding_history_cancels_the_in_flight_revision_selection',
            'test_revision_selected_during_details_can_play_to_the_end_of_its_cut',
            'test_first_details_finish_after_selecting_a_revision',
            'test_failed_playback_does_not_leave_stale_controls',
            'test_failed_analytics_keeps_current_playback',
            'test_returning_to_live_before_a_newer_list_reply_catches_up_details',
            'test_historical_choice_stays_on_its_cut_during_refresh',
            'test_refresh_stops_playback_before_it_discards_failed_controls',
            'test_failed_refresh_leaves_pending_details_active',
            'test_failed_detail_retry_keeps_playback_and_timeline_for_the_same_cut',
            'test_hovered_edit_bucket_refreshes',
            'test_edit_activity_clips_exceptional_peaks',
            'test_edit_activity_roving_focus',
            'test_refresh_retries_failed_playback_continuation_for_the_same_cut',
            'test_successful_refresh_retries_stalled_playback',
            'test_failed_then_successful_refresh_retries_stalled_playback_once',
        )
        self.reviewer, self.participant, self.endpoint, self.headers, _ = open_room(
            browser, os.environ["BASE_URL"].rstrip("/"), controlled_clock=self.controlled_clock
        )
        if self.controlled_clock:
            policy = self.reviewer.request.get(self.endpoint+'/settings')
            self.assertEqual(policy.status, 200)
            self.poll_interval = policy.json()['history']['refresh_interval_ms']
            self.assertGreater(self.poll_interval, 0)
        self.panel = self.reviewer.get_by_role("complementary", name="Room history")
        self.timeline = self.reviewer.get_by_role("region", name="History timeline")
        self.editor = self.participant.get_by_label("Code editor")
        self.rows = self.panel.locator("[data-history-key]")

    def button(self, name):
        return self.panel.get_by_role("button", name=name, exact=True)

    def first_edit(self):
        self.editor.fill("one")
        self.poll_after_edit("one")
        expect(self.timeline).to_have_attribute("data-last-revision", "1")
        expect(self.button("Play")).to_be_visible()

    def poll_after_edit(self, code):
        if self.controlled_clock:
            # Observe the real server-applied echo before advancing one configured
            # client polling interval. Never race that interval against the same
            # five-second assertion timeout or change server time/settings.
            expect(self.reviewer.get_by_label('Code editor')).to_have_text(code)
            self.reviewer.clock.fast_forward(self.poll_interval)

    def test_slow_details_make_progress_during_continuous_edits(self):
        # Real polling is intentional here: advancing virtual time by a full
        # interval on each edit also ages held requests past their deadlines.
        self.editor.fill("one")
        expect(self.timeline).to_have_attribute("data-last-revision", "1", timeout=10000)
        expect(self.button("Play")).to_be_visible()
        pending = []
        delaying = True
        patterns = ("**/history/analytics?*", "**/history/revisions?*")

        def delay(route):
            if delaying:
                pending.append((time.monotonic() + 2, route, route.fetch()))
            else:
                route.continue_()

        for pattern in patterns:
            self.reviewer.route(pattern, delay)
        self.panel.get_by_label("History detail").press("End")
        start = time.monotonic()
        last_step = -1
        revision_count = 1
        samples = []
        while time.monotonic() - start < 20:
            step = int((time.monotonic() - start) * 2)
            if step != last_step:
                self.editor.fill("edit" + str(step))
                self.poll_after_edit("edit" + str(step))
                last_step = step
                revision_count += 1
                samples.append((
                    self.timeline.get_attribute("data-last-revision", timeout=2500),
                    self.button("Play").count(),
                ))
            while pending and pending[0][0] <= time.monotonic():
                _, route, response = pending.pop(0)
                route.fulfill(response=response)
            self.reviewer.wait_for_timeout(50)

        self.assertTrue(all(play == 1 for _, play in samples), samples)
        self.assertGreater(len({revision for revision, _ in samples}), 2, samples)
        self.assertEqual(
            [int(revision) for revision, _ in samples],
            sorted(int(revision) for revision, _ in samples),
        )
        delaying = False
        for _, route, response in pending:
            route.fulfill(response=response)
        expect(self.rows.first).to_contain_text(f"Revision {revision_count} ")
        expect(self.timeline).to_have_attribute("data-last-revision", str(revision_count))

    def hold_response(self, pattern):
        held = []
        self.reviewer.route(pattern, lambda route: held.append((route, route.fetch())), times=1)
        return held

    def wait_for_held_response(self, held):
        for _ in range(100):
            if held:
                return held[0]
            self.reviewer.wait_for_timeout(50)
        self.fail("No history request was intercepted")

    def test_chart_and_playback_change_cuts_together(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        held = self.hold_response("**/history/revisions?*")
        self.editor.fill("two words")
        response = self.wait_for_held_response(held)
        try:
            expect(self.rows.first).to_contain_text("Revision 2 ")
            expect(self.timeline).to_have_attribute("data-last-revision", "1")
            expect(self.button("Play")).to_be_visible()
            expect(self.panel.get_by_text("Updating history details…")).to_be_visible()
        finally:
            release_history_response(response)
        expect(self.timeline).to_have_attribute("data-last-revision", "2")

    def test_returning_to_live_resumes_details_after_a_manual_selection(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        held = self.hold_response("**/history/analytics?*")
        self.button("Refresh").click()
        response = self.wait_for_held_response(held)
        try:
            self.editor.fill("two")
            self.poll_after_edit("two")
            expect(self.rows.first).to_contain_text("Revision 2 ")
            self.rows.first.click()
            expect(self.reviewer.get_by_label("Historical code")).to_have_text("two")
            expect(self.timeline).to_have_attribute("data-last-revision", "2")
        finally:
            release_history_response(response)
        self.button("Live").click()
        expect(self.timeline).to_have_attribute("data-last-revision", "2")

    def test_hiding_history_cancels_the_in_flight_revision_selection(self):
        self.first_edit()
        held = self.hold_response("**/history/revisions/1*")
        self.rows.first.click()
        response = self.wait_for_held_response(held)
        try:
            with self.reviewer.expect_event(
                "requestfailed", predicate=lambda request: "/history/revisions/1" in request.url
            ):
                self.button("Hide history").click()
        finally:
            release_history_response(response)
        expect(self.reviewer.get_by_label("Code editor")).to_be_editable()
        expect(self.reviewer.get_by_label("Historical code")).to_have_count(0)

    def record_two_more_revisions(self):
        self.editor.press("End")
        self.editor.press_sequentially("xy")
        self.poll_after_edit("onexy")
        expect(self.rows.first).to_contain_text("Revision 3 ", timeout=9000)

    def test_revision_selected_during_details_can_play_to_the_end_of_its_cut(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        held = self.hold_response("**/history/analytics?*")
        self.record_two_more_revisions()
        response = self.wait_for_held_response(held)
        historical = self.reviewer.get_by_label("Historical code")
        try:
            self.panel.locator('[data-history-key="2"]').click()
            expect(historical).to_have_text("onex")
        finally:
            release_history_response(response)
        expect(self.panel.get_by_label("Playback time")).to_have_attribute("aria-valuetext", "Revision 2")
        self.button("Play").click()
        expect(historical).to_have_text("onexy")

    def test_first_details_finish_after_selecting_a_revision(self):
        self.first_edit()
        self.button("Hide history").click()
        held = self.hold_response("**/history/revisions?*")
        self.reviewer.get_by_role("button", name="History", exact=True).click()
        response = self.wait_for_held_response(held)
        try:
            self.rows.first.click()
            expect(self.reviewer.get_by_label("Historical code")).to_have_text("one")
        finally:
            release_history_response(response)
        expect(self.button("Play")).to_be_visible()
        expect(self.timeline).to_have_attribute("data-last-revision", "1")

    def exercise_partial_details_failure(self, missing):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        metric = self.timeline.get_by_role("button", name="Code size", exact=True)
        metric.press("Space")
        pattern = f"**/history/{missing}?*"
        self.reviewer.route(pattern, lambda route: route.fulfill(status=503))
        self.record_two_more_revisions()
        label = "Playback" if missing == "revisions" else "Timeline"
        expect(self.panel.get_by_text(f"Unavailable: {label}", exact=False)).to_be_visible()
        expect(metric).to_be_focused()
        historical = self.reviewer.get_by_label("Historical code")
        self.panel.locator('[data-history-key="2"]').click()
        expect(historical).to_have_text("onex")
        if missing == "revisions":
            expect(self.button("Play")).to_have_count(0)
            expect(self.panel.get_by_label("Playback time")).to_have_count(0)
            expect(self.timeline).to_have_attribute("data-last-revision", "3")
        else:
            expect(self.timeline.locator(".plot > svg")).to_have_count(0)
            expect(self.timeline.get_by_label("Timeline revision")).to_have_count(0)
            expect(self.panel.get_by_label("Playback time")).to_have_attribute("aria-valuetext", "Revision 2")
            self.button("Play").click()
            expect(historical).to_have_text("onexy")
            self.panel.locator('[data-history-key="2"]').click()
            expect(historical).to_have_text("onex")
        self.reviewer.unroute(pattern)
        self.button("Refresh").click()
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        expect(metric).to_have_attribute("aria-pressed", "true")
        expect(self.panel.get_by_label("Playback time")).to_have_attribute("aria-valuetext", "Revision 2")
        expect(historical).to_have_text("onex")
        expect(self.button("Play")).to_be_enabled()

    def test_failed_playback_does_not_leave_stale_controls(self):
        self.exercise_partial_details_failure("revisions")

    def test_failed_analytics_keeps_current_playback(self):
        self.exercise_partial_details_failure("analytics")

    def test_finished_run_shows_its_status_and_retries_missing_output(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Running")
        card.click()
        historical = self.reviewer.get_by_label("Historical code")
        expect(historical).to_be_visible()
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        held = []
        self.reviewer.route("**/history/feed?*", lambda route: held.append(route), times=1)
        self.button("Refresh").click()
        output = self.reviewer.get_by_role("region", name="Output")
        expect(card).to_contain_text("Completed")
        expect(output.locator(".run-status")).to_have_text("Completed")
        expect(output.get_by_text("Loading run output…")).to_be_visible()
        route = self.wait_for_held_response(held)
        with self.reviewer.expect_response("**/history/feed?*") as reply:
            route.fulfill(status=503)
        self.assertEqual(reply.value.status, 503)
        expect(output.get_by_text("Run output is unavailable. Refresh History to retry.")).to_be_visible()
        expect(historical).to_be_visible()
        self.button("Refresh").click()
        expect(output.get_by_label("Standard output")).to_have_text("hello")
        expect(output.get_by_text("Run output is unavailable.", exact=False)).to_have_count(0)

    def test_returning_to_live_before_a_newer_list_reply_catches_up_details(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        held = self.hold_response("**/history/list?detail=revisions*")
        self.editor.press("End")
        self.editor.press("x")
        response = self.wait_for_held_response(held)
        try:
            self.panel.locator('[data-history-key="1"]').click()
            expect(self.reviewer.get_by_label("Historical code")).to_have_text("one")
            self.button("Live").click()
            expect(self.reviewer.get_by_label("Code editor")).to_have_text("onex")
        finally:
            release_history_response(response)
        expect(self.rows.first).to_contain_text("Revision 2 ")
        # The list and the timeline complete through separate requests. Allow
        # the pending detail refresh to finish while still requiring cut 2.
        expect(self.timeline).to_have_attribute("data-last-revision", "2", timeout=15000)

    def test_historical_choice_stays_on_its_cut_during_refresh(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        self.record_two_more_revisions()
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        self.panel.locator('[data-history-key="2"]').click()
        historical = self.reviewer.get_by_label("Historical code")
        expect(historical).to_have_text("onex")
        self.editor.press("z")
        expect(self.participant.get_by_text("Synced", exact=True)).to_be_visible()
        held = self.hold_response("**/history/list?detail=revisions*")
        self.button("Refresh").click()
        response = self.wait_for_held_response(held)
        try:
            self.panel.locator('[data-history-key="3"]').click()
            expect(historical).to_have_text("onexy")
        finally:
            release_history_response(response)
        expect(self.rows.first).to_contain_text("Revision 4 ")
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        expect(self.panel.get_by_label("Playback time")).to_have_attribute("aria-valuetext", "Revision 3")
        expect(historical).to_have_text("onexy")

    def test_refresh_stops_playback_before_it_discards_failed_controls(self):
        self.first_edit()
        self.panel.get_by_label("History detail").press("End")
        self.reviewer.wait_for_timeout(2500)
        self.editor.fill("next")
        self.poll_after_edit("next")
        expect(self.timeline).to_have_attribute("data-last-revision", "2")
        self.panel.locator('[data-history-key="1"]').click()
        historical = self.reviewer.get_by_label("Historical code")
        expect(historical).to_have_text("one")
        with self.reviewer.expect_response("**/history/revisions/1"):
            self.button("Play").click()
        expect(self.button("Pause")).to_be_visible()
        self.editor.fill("newer cut")
        expect(self.participant.get_by_text("Synced", exact=True)).to_be_visible()
        self.reviewer.route("**/history/revisions?*", lambda route: route.fulfill(status=503))
        self.button("Refresh").click()
        expect(self.panel.locator('[data-history-key="3"]')).to_be_visible()
        expect(self.panel.get_by_text("Unavailable: Playback", exact=False)).to_be_visible()
        expect(self.button("Play")).to_have_count(0)
        self.reviewer.wait_for_timeout(3300)
        expect(historical).to_have_text("one")

    def test_missing_run_output_uses_the_run_summary_outside_the_visible_filter(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Running")
        card.click()
        expect(self.reviewer.get_by_label("Historical code")).to_be_visible()
        self.button("Notes").click()
        expect(card).to_have_count(0)
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        self.reviewer.route("**/history/feed?*", lambda route: route.fulfill(status=503), times=1)
        self.button("Refresh").click()
        output = self.reviewer.get_by_role("region", name="Output")
        expect(output.locator(".run-status")).to_have_text("Completed")
        expect(output.get_by_text("Run output is unavailable.", exact=False)).to_be_visible()
        self.button("Refresh").click()
        expect(output.get_by_label("Standard output")).to_have_text("hello")

    def test_late_list_response_cannot_restore_an_old_filter(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Completed")
        card.click()
        expect(self.reviewer.get_by_label("Historical code")).to_be_visible()
        self.reviewer.evaluate(r"""() => {
            const fetch = window.fetch.bind(window);
            const gate = new Promise(resolve => { window.releaseOldFilter = resolve; });
            window.fetch = async (input, options) => {
                if (!/history\/list\?.*&kind=notes(?:&|$)/.test(String(input)))
                    return fetch(input, options);
                window.oldFilterSignal = options.signal;
                const response = await fetch(input, {...options, signal: undefined});
                window.oldFilterWaiting = response.ok;
                await gate;
                window.oldFilterDelivered = true;
                return response;
            };
        }""")
        self.button("Notes").click()
        self.reviewer.wait_for_function("() => window.oldFilterWaiting")
        expect(self.button("Runs")).to_be_disabled()
        self.button("Hide history").click()
        self.reviewer.get_by_role("button", name="History", exact=True).click()
        self.button("Runs").click()
        expect(self.button("Runs")).to_have_attribute("aria-pressed", "true")
        expect(card).to_be_visible()
        self.assertTrue(self.reviewer.evaluate("() => window.oldFilterSignal.aborted"))
        self.reviewer.evaluate("""async () => {
            window.releaseOldFilter();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }""")
        self.assertTrue(self.reviewer.evaluate("() => window.oldFilterDelivered"))
        expect(card).to_be_visible()
        expect(self.panel.get_by_text("No review notes yet.", exact=True)).to_have_count(0)

    def test_initial_completed_run_shows_code_before_refresh_replaces_stalled_output(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Completed")
        held = self.hold_response("**/history/feed?*")
        card.click()
        first_feed = self.wait_for_held_response(held)
        output = self.reviewer.get_by_role("region", name="Output")
        try:
            expect(self.reviewer.get_by_label("Historical code")).to_be_visible()
            expect(output.locator(".run-status")).to_have_text("Completed")
            expect(output.get_by_text("Loading run output…")).to_be_visible()
            with self.reviewer.expect_response("**/history/feed?*") as reply:
                self.button("Refresh").click()
            self.assertEqual(reply.value.status, 200)
            expect(output.get_by_label("Standard output")).to_have_text("hello")
        finally:
            release_history_response(first_feed)
        expect(output.get_by_label("Standard output")).to_have_text("hello")

    def test_failed_refresh_leaves_pending_details_active(self):
        self.first_edit()
        self.button("Hide history").click()
        self.reviewer.evaluate(r"""() => {
            const fetch = window.fetch.bind(window);
            const gate = new Promise(resolve => { window.releaseRevisions = resolve; });
            window.fetch = async (input, options) => {
                const response = await fetch(input, options);
                if (!window.heldRevisions && /history\/revisions\?/.test(String(input))) {
                    window.heldRevisions = options.signal;
                    await gate;
                }
                return response;
            };
        }""")
        self.reviewer.get_by_role("button", name="History", exact=True).click()
        self.reviewer.wait_for_function("() => Boolean(window.heldRevisions)")
        try:
            self.rows.first.click()
            historical = self.reviewer.get_by_label("Historical code")
            expect(historical).to_have_text("one")
            self.reviewer.route("**/history/list?*", lambda route: route.fulfill(status=503), times=1)
            self.button("Refresh").click()
            expect(self.panel.get_by_text("History is unavailable.", exact=True)).to_be_visible()
            self.assertFalse(self.reviewer.evaluate("() => window.heldRevisions.aborted"))
        finally:
            self.reviewer.evaluate("() => window.releaseRevisions()")
        expect(self.button("Play")).to_be_visible()
        expect(historical).to_have_text("one")
        with self.reviewer.expect_response(lambda reply: "/history/list?" in reply.url and reply.ok):
            self.button("Refresh").click()
        expect(self.panel.get_by_text("History is unavailable.", exact=True)).to_have_count(0)
        expect(self.button("Play")).to_be_visible()

    def exercise_refresh_retries_stalled_playback(self, failed_first):
        self.first_edit()
        self.editor.press("End")
        self.editor.press_sequentially("xy")
        self.poll_after_edit("onexy")
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        self.button("Hide history").click()
        self.reviewer.evaluate(r"""() => {
            const fetch = window.fetch.bind(window);
            const gate = new Promise(resolve => { window.releaseOldPlayback = resolve; });
            window.playbackRequests = [];
            window.playbackStatuses = [];
            window.fetch = async (input, options) => {
                if (!/history\/revisions\?/.test(String(input))) return fetch(input, options);
                const first = window.playbackRequests.push(options.signal) === 1;
                const response = await fetch(input, options);
                window.playbackStatuses.push(response.status);
                if (!first) return response;
                // Release the real HTTP connection before simulating a stalled
                // application-level response. The test deliberately discards
                // this body and delivers a late error after cancellation.
                await response.arrayBuffer();
                window.oldPlaybackWaiting = true;
                await gate;
                return new Response(null, {status: 503});
            };
        }""")
        self.reviewer.get_by_role("button", name="History", exact=True).click()
        self.reviewer.wait_for_function("() => window.oldPlaybackWaiting")
        self.panel.get_by_label("History detail").press("End")
        self.panel.locator('[data-history-key="2"]').click()
        historical = self.reviewer.get_by_label("Historical code")
        expect(historical).to_have_text("onex")
        cut = tuple(int(self.panel.get_attribute("data-through-" + bound + "-seq")) for bound in ("event", "review"))
        try:
            if failed_first:
                self.reviewer.route("**/history/list?detail=revisions*", lambda route: route.fulfill(status=503), times=1)
                self.button("Refresh").click()
                expect(self.panel.get_by_text("History is unavailable.", exact=True)).to_be_visible()
                self.assertEqual(self.reviewer.evaluate("() => window.playbackRequests.length"), 1)
                self.assertFalse(self.reviewer.evaluate("() => window.playbackRequests[0].aborted"))
            # Pin the actual list request in the same fetch wrapper chain.
            # Removing a one-shot Playwright route after route.fetch/fulfill
            # can leave the concurrent retry intercepted until its timeout.
            bounds = {
                f"through_{bound}_seq": int(self.panel.get_attribute(f"data-through-{bound}-seq"))
                for bound in ("event", "review")
            }
            self.reviewer.evaluate(r"""bounds => {
                const fetch = window.fetch.bind(window);
                window.fetch = (input, options) => {
                    if (!/history\/list\?/.test(String(input))) return fetch(input, options);
                    window.fetch = fetch;
                    const url = new URL(String(input), location.origin);
                    for (const [key, value] of Object.entries(bounds)) url.searchParams.set(key, value);
                    return fetch(url.pathname + url.search, options);
                };
            }""", bounds)
            with self.reviewer.expect_response("**/history/list?detail=revisions*") as reply:
                self.button("Refresh").click()
            self.assertEqual(reply.value.status, 200)
            result = reply.value.json()
            self.assertEqual((result["through_event_seq"], result["through_review_seq"]), cut)
            # The retry is a separate HTTP request. Wait for its response before
            # asserting the playback controls, including when a proxy queues it.
            self.reviewer.wait_for_function("() => window.playbackStatuses.length >= 2", timeout=15000)
            self.assertEqual(self.reviewer.evaluate("() => window.playbackStatuses"), [200, 200])
            expect(self.button("Play")).to_be_visible(timeout=5000)
            expect(self.panel.get_by_label("Playback time")).to_have_attribute("aria-valuetext", "Revision 2")
            self.assertEqual(self.reviewer.evaluate("() => window.playbackRequests.length"), 2)
            self.assertTrue(self.reviewer.evaluate("() => window.playbackRequests[0].aborted"))
        except (AssertionError, Error):
            print("Playback requests and replies", self.reviewer.evaluate(
                "() => [window.playbackRequests.map(signal => signal.aborted), window.playbackStatuses]"
            ))
            print(self.panel.inner_text())
            raise
        finally:
            self.reviewer.evaluate("() => window.releaseOldPlayback()")
        expect(self.panel.get_by_text("Unavailable: Playback", exact=False)).to_have_count(0)
        self.button("Play").click()
        expect(historical).to_have_text("onexy")

    def test_successful_refresh_retries_stalled_playback(self):
        self.exercise_refresh_retries_stalled_playback(failed_first=False)

    def test_failed_then_successful_refresh_retries_stalled_playback_once(self):
        self.exercise_refresh_retries_stalled_playback(failed_first=True)

    def pin_next_refresh(self):
        bounds = {
            f"through_{bound}_seq": int(self.panel.get_attribute(f"data-through-{bound}-seq"))
            for bound in ("event", "review")
        }

        def pin_refresh(route):
            route.fulfill(response=route.fetch(url=route.request.url + "".join(
                f"&{key}={value}" for key, value in bounds.items()
            )))

        self.reviewer.route("**/history/list?*", pin_refresh, times=1)
        return bounds

    def test_failed_detail_retry_keeps_playback_and_timeline_for_the_same_cut(self):
        self.first_edit()
        self.rows.first.click()
        seek = self.panel.get_by_label("Playback time")
        expect(seek).to_have_attribute("aria-valuetext", "Revision 1")
        details_loading = self.panel.get_by_text("history details…", exact=False)
        expect(details_loading).to_have_count(0)
        bounds = self.pin_next_refresh()
        self.reviewer.route("**/history/analytics?*", lambda route: route.fulfill(status=503), times=1)
        self.reviewer.route("**/history/review?*", lambda route: route.fulfill(status=503), times=1)
        self.reviewer.route("**/history/revisions?*", lambda route: route.fulfill(status=503), times=1)
        with self.reviewer.expect_response("**/history/list?*") as reply:
            with self.reviewer.expect_response("**/history/revisions?*") as retry:
                self.button("Refresh").click()
        self.assertEqual(reply.value.status, 200)
        self.assertEqual({key: reply.value.json()[key] for key in bounds}, bounds)
        self.assertEqual(retry.value.status, 503)
        expect(details_loading).to_have_count(0)
        expect(self.button("Play")).to_be_visible()
        expect(seek).to_have_attribute("aria-valuetext", "Revision 1")
        expect(self.timeline).to_have_attribute("data-last-revision", "1")
        expect(self.panel.get_by_text("Unavailable:", exact=False)).to_have_count(0)

    def test_refresh_retries_failed_playback_continuation_for_the_same_cut(self):
        self.reviewer.route("**/history/revisions?*", lambda route: route.fulfill(
            response=route.fetch(url=route.request.url + "&limit=2")
        ))
        self.first_edit()
        self.editor.press("End")
        self.editor.press_sequentially("wxyz")
        self.poll_after_edit("onewxyz")
        expect(self.timeline).to_have_attribute("data-last-revision", "5")
        self.panel.get_by_label("History detail").press("End")
        continuation = re.compile(r"/history/revisions\?.*&after_revision=2$")
        self.reviewer.route(continuation, lambda route: route.fulfill(status=503), times=1)
        self.panel.locator('[data-history-key="5"]').click()
        expect(self.reviewer.get_by_label("Historical code")).to_have_text("onewxyz")
        failure = self.panel.get_by_text("Unavailable: Older playback revisions", exact=False)
        expect(failure).to_be_visible()
        seek = self.panel.get_by_label("Playback time")
        expect(seek).to_have_count(0)
        self.pin_next_refresh()
        with self.reviewer.expect_response(continuation, timeout=5000) as retry:
            self.button("Refresh").click()
        self.assertEqual(retry.value.status, 200)
        expect(failure).to_have_count(0)
        expect(seek).to_have_attribute("aria-valuetext", "Revision 5")

    def test_completed_output_can_wait_for_the_selected_document(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Completed")
        held = self.hold_response("**/history/revisions/0?*")
        with self.reviewer.expect_response("**/history/feed?*") as reply:
            card.click()
        self.assertIn("hello", reply.value.text())
        response = self.wait_for_held_response(held)
        historical = self.reviewer.get_by_label("Historical code")
        try:
            expect(historical).to_have_count(0)
            expect(self.reviewer.get_by_label("Standard output")).to_have_count(0)
        finally:
            release_history_response(response)
        expect(historical).to_be_visible()
        expect(self.reviewer.get_by_label("Standard output")).to_have_text("hello")

    def test_hovered_edit_bucket_refreshes(self):
        # Keep the chart range stable even as the live candidate clock advances.
        # This isolates a keyed bucket's value refresh from changes in geometry.
        start = datetime.now(timezone.utc) - timedelta(minutes=1)
        stamp = lambda minutes: (start + timedelta(minutes=minutes)).isoformat()
        fixture = None
        counts = (8, 2)

        def analytics(route):
            nonlocal fixture
            response = route.fetch()
            self.assertTrue(response.ok)
            data = response.json()
            if fixture is None and data["edits"]:
                fixture = {
                    "range_start_at": stamp(0),
                    "range_end_at": stamp(2),
                    "bucket": dict(data["edits"][0], started_at=stamp(0), ended_at=stamp(1)),
                }
            if fixture:
                data.update({key: fixture[key] for key in ("range_start_at", "range_end_at")})
                data["edits"] = [] if counts is None else [dict(fixture["bucket"], added=counts[0], deleted=counts[1])]
            route.fulfill(response=response, json=data)

        self.reviewer.route("**/history/analytics?*", analytics)
        self.first_edit()
        chart = self.timeline.get_by_role("group", name="Characters edited by time")
        tip = self.timeline.get_by_role("tooltip")
        chart.get_by_role("group", name=re.compile("Total: 10 · Added: 8 · Removed: 2")).locator("rect").first.hover()
        expect(tip).to_contain_text("Total: 10 · Added: 8 · Removed: 2")
        counts = (12, 4)
        self.editor.fill("two words")
        self.poll_after_edit("two words")
        expect(self.timeline).to_have_attribute("data-last-revision", "2")
        expect(tip).to_contain_text("Total: 16 · Added: 12 · Removed: 4")
        counts = None
        self.editor.fill("three words")
        self.poll_after_edit("three words")
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        expect(tip).to_have_count(0)
        counts = (12, 4)
        self.editor.fill("four words")
        self.poll_after_edit("four words")
        expect(self.timeline).to_have_attribute("data-last-revision", "4")
        chart.get_by_role("group", name=re.compile("Total: 16 · Added: 12 · Removed: 4")).locator("rect").first.hover()
        expect(tip).to_be_visible()
        # Keyboard activation preserves pointer position.
        self.timeline.get_by_role("button", name="Code size", exact=True).press("Enter")
        expect(tip.filter(has_text="Total:")).to_have_count(0)
        expect(tip).to_have_text("Code size")

    def test_edit_activity_clips_exceptional_peaks(self):
        start = datetime.now(timezone.utc) - timedelta(minutes=10)

        def analytics(route):
            response = route.fetch()
            data = response.json()
            if data["size"]:
                stamp = lambda i: (start + timedelta(minutes=i)).isoformat()
                data["range_start_at"], data["range_end_at"] = stamp(0), stamp(10)
                data["edits"] = [
                    dict(started_at=stamp(i), ended_at=stamp(i + 1), added=added, deleted=deleted)
                    for i, (added, deleted) in enumerate([(100, 0)] * 9 + [(200, 100)])
                ]
            route.fulfill(response=response, json=data)

        self.reviewer.route("**/history/analytics?*", analytics)
        self.first_edit()
        chart = self.timeline.get_by_role("group", name="Characters edited by time")
        peak = chart.get_by_role("group", name=re.compile("Total: 300 · Added: 200 · Removed: 100"))
        expect(self.timeline.locator(".peak-labels")).to_have_text("↑300")
        original_viewport = self.reviewer.viewport_size
        for width, height in ((1360, 900), (1920, 800), (2560, 900)):
            self.reviewer.set_viewport_size({"width": width, "height": height})
            assert_timeline_geometry(self.timeline)
            self.assertLessEqual(self.timeline.locator(".plot").bounding_box()["height"], 108)
            self.assertGreater(self.reviewer.locator(".cm-editor").first.bounding_box()["height"], 150)
        self.reviewer.set_viewport_size(original_viewport)

        heights = peak.locator("rect").evaluate_all("(rects) => rects.map(rect => Number(rect.getAttribute('height')))")
        self.assertAlmostEqual(sum(heights), 36)
        self.assertAlmostEqual(heights[0] / heights[1], 2)
        peak.focus()
        expect(self.timeline.get_by_role("tooltip")).to_contain_text("Total: 300 · Added: 200 · Removed: 100")
        peak.press("Escape")
        expect(self.timeline.get_by_role("tooltip")).to_have_count(0)
        self.timeline.get_by_role("button", name="Code size", exact=True).click()
        expect(self.timeline.locator(".peak-labels")).to_have_count(0)

    def test_group_popup_uses_available_space(self):
        now = datetime.now(timezone.utc)

        def analytics(route):
            response = route.fetch()
            data = response.json()
            data["range_start_at"] = (now - timedelta(minutes=45)).isoformat()
            data["range_end_at"] = (now + timedelta(minutes=45)).isoformat()
            route.fulfill(response=response, json=data)

        self.reviewer.route("**/history/analytics?*", analytics)
        self.first_edit()
        for i in range(3):
            run = start_run(self.participant, self.endpoint, self.headers, 1)
            finish_run(self.participant, self.endpoint, self.headers, run, str(i))
            if i < 2:
                time.sleep(1.05)
        note = self.reviewer.request.post(self.endpoint + "/history/notes",
                                          headers=self.headers,
                                          data={"text": "Long synthetic note " * 25, "live": True})
        self.assertTrue(note.ok)
        self.button("Refresh").click()
        group = self.timeline.get_by_role("button", name="3 runs · 1 note", exact=True)
        expect(group).to_be_visible(timeout=15000)
        group.click()
        popup = self.reviewer.get_by_role("dialog", name="Timeline events")
        expect(popup).to_be_visible()
        anchor, box = group.bounding_box(), popup.bounding_box()
        self.assertGreaterEqual(box["y"], anchor["y"] + anchor["height"] - 0.5)
        self.assertLessEqual(box["y"] + box["height"], self.reviewer.viewport_size["height"])
        self.reviewer.keyboard.press("Escape")
        expect(popup).not_to_be_visible()

    def test_edit_activity_roving_focus(self):
        start = datetime.now(timezone.utc) - timedelta(minutes=5)
        counts = [3, 0, 9, 0, 12]

        def analytics(route):
            response = route.fetch()
            data = response.json()
            if data["size"]:
                stamp = lambda i: (start + timedelta(minutes=i)).isoformat()
                data["range_start_at"], data["range_end_at"] = stamp(0), stamp(5)
                data["edits"] = [
                    dict(started_at=stamp(i), ended_at=stamp(i + 1), added=count, deleted=0)
                    for i, count in enumerate(counts)
                ]
            route.fulfill(response=response, json=data)

        self.reviewer.route("**/history/analytics?*", analytics)
        self.first_edit()
        chart = self.timeline.get_by_role("group", name="Characters edited by time")
        bars = chart.locator("g[tabindex]")
        tip = self.timeline.get_by_role("tooltip")
        add = self.timeline.get_by_role("button", name="Add note")
        next_control = self.timeline.locator(".axis button").first
        expect(bars).to_have_count(3)
        expect(chart.locator('g[tabindex="0"]')).to_have_count(1)
        add.focus()
        self.reviewer.keyboard.press("Tab")
        expect(bars.nth(0)).to_be_focused()
        expect(tip).to_contain_text("Total: 3")
        self.reviewer.keyboard.press("ArrowRight")
        expect(bars.nth(1)).to_be_focused()
        expect(tip).to_contain_text("Total: 9")
        self.reviewer.keyboard.press("ArrowDown")
        expect(bars.nth(2)).to_be_focused()
        self.reviewer.keyboard.press("ArrowLeft")
        expect(bars.nth(1)).to_be_focused()
        self.reviewer.keyboard.press("Home")
        expect(bars.nth(0)).to_be_focused()
        self.reviewer.keyboard.press("End")
        expect(bars.nth(2)).to_be_focused()
        self.reviewer.keyboard.press("Escape")
        expect(tip).to_have_count(0)
        self.reviewer.keyboard.press("Shift+Tab")
        expect(add).to_be_focused()
        self.reviewer.keyboard.press("Tab")
        expect(bars.nth(2)).to_be_focused()
        self.reviewer.keyboard.press("Tab")
        expect(next_control).to_be_focused()
        expect(next_control).to_have_attribute("aria-pressed", "false")
        next_control.press("Space")
        expect(next_control).to_have_attribute("aria-pressed", "true")
        next_control.press("Space")
        expect(next_control).to_have_attribute("aria-pressed", "false")
        self.reviewer.keyboard.press("Shift+Tab")
        expect(bars.nth(2)).to_be_focused()

        # The focused bucket survives a Live cut with updated exact values.
        counts[4] = 15
        self.editor.fill("two words")
        self.poll_after_edit("two words")
        expect(self.timeline).to_have_attribute("data-last-revision", "2")
        expect(bars.nth(2)).to_be_focused()
        expect(tip).to_contain_text("Total: 15")
        # A bucket removed by the new cut moves focus to the nearest survivor.
        counts[4] = 0
        self.editor.fill("three words")
        self.poll_after_edit("three words")
        expect(self.timeline).to_have_attribute("data-last-revision", "3")
        expect(bars).to_have_count(2)
        expect(bars.nth(1)).to_be_focused()
        expect(tip).to_contain_text("Total: 9")
        expect(chart.locator('g[tabindex="0"]')).to_have_count(1)

        # The single stop remains usable while a cut has no active intervals.
        counts[:] = [0] * 5
        self.editor.fill("four words")
        self.poll_after_edit("four words")
        expect(self.timeline).to_have_attribute("data-last-revision", "4")
        expect(bars).to_have_count(0)
        expect(chart).to_be_focused()
        expect(chart).to_have_attribute("tabindex", "0")
        expect(tip).to_have_count(0)
        counts[1] = 7
        self.editor.fill("five words")
        self.poll_after_edit("five words")
        expect(self.timeline).to_have_attribute("data-last-revision", "5")
        expect(bars.nth(0)).to_be_focused()
        expect(tip).to_contain_text("Total: 7")

        # A background update must never steal focus from another control.
        add.focus()
        counts[:] = [0, 0, 0, 11, 0]
        self.editor.fill("six words")
        self.poll_after_edit("six words")
        expect(self.timeline).to_have_attribute("data-last-revision", "6")
        expect(add).to_be_focused()
        self.reviewer.keyboard.press("Tab")
        expect(bars.nth(0)).to_be_focused()
        expect(tip).to_contain_text("Total: 11")

    def test_metric_survives_live_update(self):
        self.first_edit()
        metric = self.timeline.get_by_role("button", name="Code size", exact=True)
        for revision, code in enumerate(("two words", "a longer sentence", "short"), 2):
            if revision == 2:
                metric.press("Space")
            self.editor.fill(code)
            self.poll_after_edit(code)
            expect(self.timeline).to_have_attribute("data-last-revision", str(revision))
            expect(metric).to_have_attribute("aria-pressed", "true")
            expect(metric).to_be_focused()
        expect(self.timeline.get_by_role("group", name="Document size by time")).to_be_visible()
        edits = self.timeline.get_by_role("button", name="Edit activity", exact=True)
        edits.press("Enter")
        expect(edits).to_have_attribute("aria-pressed", "true")
        expect(metric).to_have_attribute("aria-pressed", "false")
        expect(self.timeline.get_by_role("group", name="Characters edited by time")).to_be_visible()

    def test_keep_visible_revision_after_many_edits(self):
        self.editor.press_sequentially("x" * 200)
        expect(self.reviewer.get_by_label("Code editor")).to_have_text("x" * 200, timeout=15000)
        self.button("Refresh").click()
        expect(self.button("Refresh")).to_be_enabled()
        self.panel.get_by_label("History detail").press("End")
        expect(self.rows.first).to_contain_text("Revision 200 ")
        self.panel.get_by_label("Author").select_option(label="Sam")

        scroller = self.panel.locator(".review-content")

        def anchor():
            return scroller.evaluate("""el => {
                const top = el.getBoundingClientRect().top;
                const row = [...el.querySelectorAll('[data-history-key]')]
                    .find(row => row.getBoundingClientRect().bottom > top);
                return {key: row.dataset.historyKey, offset: row.getBoundingClientRect().top - top};
            }""")

        for _ in range(2):
            self.button("Load more").click()
        expect(self.rows).to_have_count(150)
        requests = []
        self.reviewer.on("request", lambda request: self.record_revision_list(request, requests))
        head = 200
        for count in (76, 1, 50, 51):
            target = self.panel.locator('[data-history-key="114"]')
            target.evaluate("row => row.scrollIntoView({block: 'start'})")
            scroller.evaluate("el => el.scrollTop += 5")
            before = anchor()
            requests.clear()
            self.editor.press_sequentially("y" * count)
            head += count
            expect(self.rows.first).to_contain_text(f"Revision {head} ", timeout=15000)
            self.reviewer.wait_for_function("""before => {
                const el = document.querySelector('.review-content');
                const top = el.getBoundingClientRect().top;
                const row = [...el.querySelectorAll('[data-history-key]')]
                    .find(row => row.getBoundingClientRect().bottom > top);
                return row?.dataset.historyKey === before.key &&
                    Math.abs(row.getBoundingClientRect().top - top - before.offset) <= 3;
            }""", arg=before)
            windows = [query for query in requests if "anchor_item" in query]
            cuts = {
                (tuple(query["through_event_seq"]), tuple(query["through_review_seq"]))
                for query in windows
            }
            self.assertTrue(windows)
            self.assertTrue(all("list_version" not in query for query in windows))
            self.assertEqual(len(windows), len(cuts), requests)
            self.assertEqual(len(requests), 2 * len(cuts), requests)
            print(f"Revision {head}: {before} → {anchor()}, two list requests per cut", flush=True)

        gap = self.button("Load events between")
        for _ in range(10):
            if not gap.is_visible():
                break
            gap.click()
            expect(self.button("Refresh")).to_be_enabled()
        keys = self.reviewer.wait_for_function("""head => {
            const panel = document.querySelector('.review');
            if ([...panel.querySelectorAll('button')].some(button => button.textContent.trim() === 'Load events between')) return false;
            const keys = [...panel.querySelectorAll('[data-history-key]')].map(row => Number(row.dataset.historyKey));
            return keys.length > 200 && keys.every((key, index) => key === head - index) && keys;
        }""", arg=head).json_value()
        target.evaluate("row => row.scrollIntoView({block: 'start'})")
        scroller.evaluate("el => el.scrollTop += 5")
        before = anchor()
        event = int(self.panel.get_attribute("data-through-event-seq"))
        review = int(self.panel.get_attribute("data-through-review-seq"))
        note = self.reviewer.request.post(
            self.endpoint + "/history/notes",
            headers=self.headers,
            data={"text": "Other reviewer activity", "live": True},
        )
        self.assertTrue(note.ok)
        self.reviewer.wait_for_function("""cut => {
            const panel = document.querySelector('.review');
            return Number(panel.dataset.throughEventSeq) >= cut.event &&
                   Number(panel.dataset.throughReviewSeq) >= cut.review;
        }""", arg={"event": event, "review": max(review + 1, note.json()["review_seq"])})
        expect(gap).to_have_count(0)
        self.assertEqual(self.rows.evaluate_all("rows => rows.map(row => Number(row.dataset.historyKey))"), keys)
        after = anchor()
        self.assertEqual(after["key"], before["key"])
        self.assertLessEqual(abs(after["offset"] - before["offset"]), 3)
        print(f"Note outside the filter: retained {len(keys)} rows and anchor {after}", flush=True)
        with self.reviewer.expect_response(
            lambda reply: "/history/list?" in reply.url and "after_item=" in reply.url
        ) as more:
            self.button("Load more").click()
        query = parse_qs(urlparse(more.value.url).query)
        self.assertNotIn("list_version", query)
        self.assertEqual(query["after_item"], [str(len(keys))])
        expect(self.rows).to_have_count(min(head, len(keys) + 50))
        extended = self.rows.evaluate_all("rows => rows.map(row => Number(row.dataset.historyKey))")
        self.assertEqual(extended, list(range(head, head - len(extended), -1)))
        self.editor.press("z")
        expect(self.rows.first).to_contain_text(f"Revision {head + 1} ", timeout=15000)


    @staticmethod
    def record_revision_list(request, requests):
        url = urlparse(request.url)
        query = parse_qs(url.query)
        if url.path.endswith("/history/list") and query.get("detail") == ["revisions"] and not query.get("kind") and not query.get("after_item"):
            requests.append(query)

    def exercise_selected_run_without_chart(self, timeout):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Running")
        card.click()
        expect(self.reviewer.get_by_label("Historical code")).to_be_visible()

        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        pattern = "**/history/analytics?*"
        held = []

        def intercept(route):
            if timeout:
                held.append(route)
            else:
                route.fulfill(status=503)

        feeds = []
        self.reviewer.on("request", lambda request: feeds.append(request) if "/history/feed?" in request.url else None)
        self.reviewer.route(pattern, intercept)
        self.button("Refresh").click()
        stdout = self.reviewer.get_by_label("Standard output")
        expect(card).to_contain_text("Completed")
        expect(stdout).to_have_text("hello", timeout=5000)
        expect(self.panel.get_by_text("Unavailable: Timeline", exact=False)).to_be_visible(timeout=12500)
        self.assertEqual(len(feeds), 1)
        for route in held:
            try:
                route.abort()
            except Error:
                pass  # The client already timed out.
        self.reviewer.unroute(pattern, intercept)
        self.button("Live").click()
        card.click()
        expect(stdout).to_have_text("hello")
        self.assertEqual(len(feeds), 1)

    def test_refresh_completion_updates_a_run_selected_during_the_list_request(self):
        run = start_run(self.participant, self.endpoint, self.headers, 0)
        self.button("Refresh").click()
        card = self.panel.get_by_role("button", name="Run · Sam", exact=False)
        expect(card).to_contain_text("Running")
        self.reviewer.route("**/session", lambda route: route.fulfill(status=503))
        finish_run(self.participant, self.endpoint, self.headers, run, "hello")
        held = self.hold_response("**/history/list?detail=episodes*")
        self.button("Refresh").click()
        response = self.wait_for_held_response(held)
        try:
            card.click()
            expect(self.reviewer.get_by_label("Historical code")).to_be_visible()
            expect(card).to_contain_text("Running")
        finally:
            release_history_response(response)
        expect(card).to_contain_text("Completed")
        expect(self.reviewer.get_by_label("Standard output")).to_have_text("hello")

    def test_selected_run_updates_without_chart(self):
        self.exercise_selected_run_without_chart(timeout=False)

    def test_selected_run_updates_when_chart_times_out(self):
        self.exercise_selected_run_without_chart(timeout=True)


class CandidateArrival(unittest.TestCase):
    def test_arrival_while_historical_refreshes_timeline_on_live_return(self):
        base = os.environ["BASE_URL"].rstrip("/")
        alias = "arrival-" + uuid4().hex[:15]
        endpoint = f"{base}/api/v1/rooms/{alias}"
        headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            reviewer = browser.new_context().new_page()
            reviewer.clock.install()
            participant = browser.new_context().new_page()
            try:
                response = reviewer.request.post(
                    f"{base}/api/v1/rooms",
                    data={"alias": alias, "display_name": "Reviewer"},
                    headers=headers,
                )
                self.assertEqual(response.status, 201)
                reviewer.goto(f"{base}/r/{alias}")
                expect(reviewer.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
                interval = reviewer.request.get(endpoint + "/settings").json()["history"]["refresh_interval_ms"]
                reviewer.get_by_label("Code editor").fill("prepared")
                expect(reviewer.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
                panel = reviewer.get_by_role("complementary", name="Room history")
                if not panel.is_visible():
                    reviewer.get_by_role("button", name="History", exact=True).click()
                timeline = reviewer.get_by_role("region", name="History timeline")
                reviewer.clock.fast_forward(interval)
                expect(timeline).to_have_attribute("data-last-revision", "1", timeout=15000)
                panel.get_by_label("History detail").press("End")
                panel.locator("[data-history-key]").first.click()
                expect(reviewer.get_by_label("Historical code")).to_have_text("prepared")
                before = reviewer.request.get(endpoint + "/history/analytics").json()
                participant.goto(f"{base}/r/{alias}")
                participant.get_by_label("Display name").fill("Candidate")
                participant.get_by_role("button", name="Join room", exact=True).click()
                expect(participant.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
                with reviewer.expect_response(
                    lambda reply: reply.url == endpoint + "/session" and reply.ok,
                    timeout=15000,
                ) as status:
                    reviewer.clock.fast_forward(interval)
                started = status.value.json()["review_status"]["interview_started_at"]
                self.assertIsNotNone(started)
                expect(reviewer.get_by_label("Historical code")).to_be_visible()
                with reviewer.expect_response(
                    lambda reply: reply.url.startswith(endpoint + "/history/analytics?") and reply.ok,
                    timeout=15000,
                ) as analytics:
                    panel.get_by_role("button", name="Live", exact=True).click()
                after = analytics.value.json()
                self.assertEqual(after["through_event_seq"], before["through_event_seq"])
                self.assertEqual(after["range_start_at"], before["range_start_at"])
                # This browser test verifies the same-cut reload, including on
                # the public CI backend pin. Storage tests verify the new end.
                self.assertIsNotNone(after["range_end_at"])
            finally:
                browser.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
