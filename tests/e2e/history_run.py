"""Exercise historical run selection and the start-permission deadline in Chromium."""
import os
from datetime import datetime
from time import sleep
from uuid import uuid4
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import Error, expect, sync_playwright


def open_room(browser, base, *, controlled_clock=False):
    alias = "history-run-" + uuid4().hex[:15]
    endpoint = f"{base}/api/v1/rooms/{alias}"
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    reviewer = browser.new_context(viewport={"width": 1360, "height": 900}, timezone_id="UTC").new_page()
    if controlled_clock:
        reviewer.clock.install()
    participant = browser.new_context().new_page()

    response = reviewer.request.post(
        f"{base}/api/v1/rooms", data={"alias": alias, "display_name": "Alex"}, headers=headers
    )
    assert response.status == 201, response.status
    reviewer.goto(f"{base}/r/{alias}")
    participant.goto(f"{base}/r/{alias}")
    participant.get_by_label("Display name").fill("Sam")
    with participant.expect_response(
        lambda response: response.request.method == "POST" and (
            response.url == endpoint + "/clients" or
            (response.url == endpoint + "/join" and not response.ok)
        )
    ) as registration:
        participant.get_by_role("button", name="Join room", exact=True).click()
    step = "Join" if registration.value.url.endswith("/join") else "Client registration"
    assert registration.value.url == endpoint + "/clients" and registration.value.status == 201, f"{step}: HTTP {registration.value.status}"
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
        edits = timeline.get_by_role("button", name="Edit activity", exact=True)
        edits.hover()
        expect(tooltip).to_have_text("Edit activity")
        expect(edits).to_have_attribute("aria-pressed", "true")
        expect(metric).to_have_attribute("aria-pressed", "false")
        metric.click()
        expect(timeline.get_by_role("group", name="Document size by time")).to_be_visible()
        expect(metric).to_have_attribute("aria-pressed", "true")
        expect(tooltip).to_have_text("Code size")
        metric.press("Escape")
        expect(tooltip).to_have_count(0)
        edits.press("Space")
        expect(edits).to_have_attribute("aria-pressed", "true")
        expect(metric).to_have_attribute("aria-pressed", "false")
        expect(timeline.get_by_role("group", name="Characters edited by time")).to_be_visible()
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
            axis = ".axis > button:not(.internal) > time"
            original = timeline.locator(axis).all_text_contents()
            localized = second_timeline.locator(axis).all_text_contents()
            assert localized != original, (original, localized)
            server_range = reviewer.request.get(endpoint + "/history/analytics").json()
            stamps = [server_range["range_start_at"], server_range["range_end_at"]]
            expected = second.evaluate(
                """stamps => stamps.map(stamp => new Intl.DateTimeFormat(undefined, {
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
        clock = timeline.get_by_label("Room duration")
        expect(clock).not_to_have_text("00:00:00", timeout=6000)
        elapsed = clock.inner_text()
        expect(clock).not_to_have_text(elapsed, timeout=3000)
        history = reviewer.get_by_role("complementary", name="Room history")
        if not history.is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        expect(history.get_by_role("link", name="Open viewer", exact=True)).to_have_count(0)
        expect(history.get_by_role("button", name="Copy viewer link", exact=True)).to_have_count(0)
        export = history.get_by_role("button", name="Export JSON", exact=True)
        refresh = history.get_by_role("button", name="Refresh", exact=True)
        expect(export).to_be_visible()
        expect(refresh).to_be_visible()
        assert abs(export.bounding_box()["y"] - refresh.bounding_box()["y"]) < 1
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


def test_playback_viewport(browser, base):
    reviewer, participant, _, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        timeline = reviewer.get_by_role("slider", name="Timeline revision")
        editor = participant.get_by_label("Code editor")
        historical = reviewer.get_by_label("Historical code")
        settings = reviewer.get_by_role("dialog", name="Editor settings")
        reviewer.get_by_role("button", name="Editor", exact=True).click()
        settings.get_by_label("Word wrap").uncheck()
        settings.get_by_role("button", name="Save", exact=True).click()
        history.get_by_label("History detail").press("End")

        def recorded(revision):
            expect(history.locator(".history-event").first).to_contain_text(
                f"Revision {revision} ", timeout=15000
            )

        initial = "\n".join([f"line_{index}" for index in range(100)] + ["bottom_" + "z" * 240])
        editor.fill(initial)
        recorded(1)
        editor.press("Control+End")
        editor.press("x")
        recorded(2)
        editor.press("Control+Home")
        editor.press("y")
        recorded(3)
        history.locator('[data-history-key="1"]').click()
        expect(timeline).to_have_value("1")
        expect(historical).to_be_visible()
        expect(historical).not_to_be_editable()
        scroller = historical.locator("xpath=..")
        scroller.evaluate("el => { el.scrollTop = el.scrollHeight; }")
        expect(historical.locator(".cm-line").last).to_have_text("bottom_" + "z" * 240)
        scroller.evaluate("el => { el.scrollLeft = el.scrollWidth; }")
        reviewer.wait_for_function("""() => {
            const el = document.querySelector('[aria-label="Historical code"]').parentElement;
            return el.scrollTop > 100 && el.scrollLeft > 100;
        }""")
        history.get_by_role("button", name="Diff", exact=True).click()
        expect(history.get_by_role("region", name="Revision diff")).to_be_visible()
        speed = history.get_by_label("Playback speed")
        speed.select_option("8")
        speed.select_option("16")

        # Observe every painted frame, including a delayed response for each
        # revision, without giving the application access to test state.
        reviewer.evaluate("""() => {
            const content = document.querySelector('[aria-label="Historical code"]');
            const note = document.querySelector('.review-head .primary');
            const diff = document.querySelector('[aria-label="Revision diff"]');
            window.playbackViewport = {frames: [], done: false};
            const capture = () => {
                const current = document.querySelector('[aria-label="Historical code"]');
                const value = document.querySelector('[aria-label="Timeline revision"]').value;
                window.playbackViewport.frames.push({
                    revision: value, same: current === content,
                    note: note?.isConnected && note === document.querySelector('.review-head .primary'),
                    diff: diff?.isConnected && diff === document.querySelector('[aria-label="Revision diff"]'),
                    top: current?.parentElement.scrollTop ?? -1,
                    left: current?.parentElement.scrollLeft ?? -1,
                    notice: document.querySelector('.recording-notice')?.textContent,
                });
                if (!window.playbackViewport.done) requestAnimationFrame(capture);
            };
            capture();
        }""")

        def delayed(route):
            response = route.fetch()
            sleep(0.15)
            route.fulfill(response=response)

        reviewer.route("**/history/revisions/*", delayed)
        history.get_by_role("button", name="Play", exact=True).click()
        expect(timeline).to_have_value("3")
        expect(history.get_by_role("button", name="Play", exact=True)).to_be_visible()
        expect(historical.locator(".cm-activeLine")).to_have_text("yline_0")
        reviewer.wait_for_function("""() => {
            const el = document.querySelector('[aria-label="Historical code"]').parentElement;
            return el.scrollTop < 50 && el.scrollLeft < 50;
        }""")
        frames = reviewer.evaluate("""() => {
            window.playbackViewport.done = true;
            return window.playbackViewport.frames;
        }""")
        assert {frame["revision"] for frame in frames} == {"1", "2", "3"}
        assert all(frame["same"] and frame["note"] and frame["diff"] for frame in frames), frames
        assert all(f"Revision {frame['revision']} · Read-only" in frame["notice"] for frame in frames), frames
        assert all(frame["top"] > 100 and frame["left"] > 100 for frame in frames
                   if frame["revision"] in ("1", "2")), frames
        reviewer.unroute("**/history/revisions/*", delayed)
        history.locator('[data-history-key="2"]').click()
        expect(timeline).to_have_value("2")
        reviewer.evaluate("""() => {
            const original = window.fetch.bind(window);
            window.fetch = async (...args) => {
                const response = await original(...args);
                if (!window.heldPlayback && String(args[0]).endsWith('/history/revisions/3')) {
                    const read = response.json.bind(response);
                    response.json = async () => {
                        const body = await read();
                        window.heldPlayback = args[1].signal;
                        await new Promise(resolve => { window.releasePlayback = resolve; });
                        return body;
                    };
                }
                return response;
            };
        }""")
        history.get_by_role("button", name="Play", exact=True).click()
        reviewer.wait_for_function("() => window.heldPlayback && window.releasePlayback")
        expect(reviewer.locator(".editor-host").filter(has=historical)).to_have_attribute("aria-busy", "true")
        expect(timeline).to_have_value("2")
        from river import download_code
        assert download_code(reviewer, initial + "x").endswith("-r2.py")
        history.get_by_role("button", name="Pause", exact=True).click()
        assert reviewer.evaluate("() => window.heldPlayback.aborted")
        reviewer.evaluate("() => window.releasePlayback()")
        expect(timeline).to_have_value("2")
        expect(historical.locator(".cm-activeLine")).to_have_text("line_0")

        reviewer.route("**/history/revisions/3", lambda route: route.fulfill(status=503, json={}), times=1)
        history.get_by_role("button", name="Play", exact=True).click()
        expect(reviewer.get_by_text("Revision is unavailable.")).to_be_visible()
        expect(history.get_by_role("button", name="Play", exact=True)).to_be_visible()
        expect(timeline).to_have_value("2")
        expect(historical.locator(".cm-activeLine")).to_have_text("line_0")
        history.locator('[data-history-key="3"]').click()
        expect(timeline).to_have_value("3")
        expect(historical.locator(".cm-activeLine")).to_have_text("yline_0")
        diff = history.get_by_role("region", name="Revision diff")
        reviewer.evaluate("""() => {
            const original = window.fetch.bind(window);
            window.fetch = async (...args) => {
                const response = await original(...args);
                if (String(args[0]).includes('/history/diff?')) {
                    const read = response.json.bind(response);
                    response.json = async () => {
                        const body = await read();
                        window.heldDiff = args[1].signal;
                        await new Promise(resolve => { window.releaseDiff = resolve; });
                        window.diffReleased = true;
                        return body;
                    };
                }
                return response;
            };
        }""")
        diff.get_by_role("button", name="Compare", exact=True).click()
        reviewer.wait_for_function("() => window.heldDiff && window.releaseDiff")
        history.locator('[data-history-key="2"]').click()
        expect(timeline).to_have_value("2")
        assert reviewer.evaluate("() => window.heldDiff.aborted")
        reviewer.evaluate("() => window.releaseDiff()")
        reviewer.wait_for_function("() => window.diffReleased")
        expect(diff.locator("pre")).to_have_count(0)
        expect(diff.get_by_role("button", name="Compare", exact=True)).to_be_enabled()
        print("history_run OK: persistent playback viewport, stable controls and 8x/16x speed", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_paged_playback(browser, base):
    reviewer, participant, endpoint, _, _ = open_room(browser, base, controlled_clock=True)
    try:
        policy = reviewer.request.get(endpoint + "/settings")
        assert policy.status == 200
        poll_interval = policy.json()["history"]["refresh_interval_ms"]
        assert poll_interval > 0
        editor = participant.get_by_label("Code editor")
        reviewer.get_by_label("Code editor").press_sequentially("_")
        expect(editor).to_have_text("_")
        editor.press("End")
        editor.press_sequentially("x" * 105)
        expect(reviewer.get_by_label("Code editor")).to_have_text("_" + "x" * 105)
        history = reviewer.get_by_role("complementary", name="Room history")
        history.get_by_role("slider", name="History detail").press("End")
        author = history.get_by_role("combobox", name="Author", exact=False)
        expect(author).to_be_enabled()
        author.select_option(label="Sam")
        load_more = history.get_by_role("button", name="Load more", exact=True)
        load_more.click()
        oldest = history.get_by_role("button", name="Revision 7 · Sam", exact=False)
        expect(oldest).to_be_visible()
        oldest.scroll_into_view_if_needed()
        scroller = history.locator(".review-content")
        anchor = scroller.evaluate("""el => {
            const top = el.getBoundingClientRect().top;
            const row = [...el.querySelectorAll('[data-history-key]')]
              .find(row => row.getBoundingClientRect().bottom > top);
            return {key: row.dataset.historyKey, offset: row.getBoundingClientRect().top - top};
        }""")
        editor.press_sequentially("y")
        # Observe the real server-applied echo before one configured client poll.
        # Server time, policy, assertion timeouts and scroll checks stay intact.
        expect(reviewer.get_by_label("Code editor")).to_have_text("_" + "x" * 105 + "y")
        reviewer.clock.fast_forward(poll_interval)
        expect(history.get_by_role("button", name="Revision 107 · Sam", exact=False)).to_be_visible()
        reviewer.wait_for_function("""anchor => {
            const scroller = document.querySelector('.review-content');
            const row = scroller?.querySelector(`[data-history-key="${CSS.escape(anchor.key)}"]`);
            return row && Math.abs(
              row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset,
            ) <= 3;
        }""", arg=anchor, timeout=6000)
        gap = history.get_by_role("button", name="Load events between", exact=True)
        if gap.is_visible():
            gap.click()
            expect(gap).to_have_count(0)
        if load_more.is_visible():
            load_more.click()
        expect(history.get_by_role("button", name="Revision 2 · Sam", exact=False)).to_be_visible()
        keys = history.locator("[data-history-key]").evaluate_all(
            """rows => rows.map(row => row.dataset.historyKey).filter(key => /^[0-9]+$/.test(key))"""
        )
        assert len(keys) == len(set(keys)) == 106
        history.get_by_role("button", name="Revision 105 · Sam", exact=False).click()
        historical = reviewer.get_by_label("Historical code")
        expect(historical).to_have_text("_" + "x" * 104)
        expect(history.get_by_role("slider", name="Playback time")).to_have_attribute("aria-valuetext", "Revision 105")
        with reviewer.expect_request(lambda request: "/history/revisions/" in request.url) as first:
            history.get_by_role("button", name="Play", exact=True).click()
        assert first.value.url.endswith("/105")
        expect(historical).to_have_text("_" + "x" * 105 + "y")
        print("history_run OK: Live page depth and playback beyond the first page", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def hold_history_response(reviewer, history, pattern):
    history.get_by_role("button", name="Hide history", exact=True).click()
    held = []

    def intercept(route):
        held.append((route, route.fetch()))

    reviewer.route(pattern, intercept, times=1)
    reviewer.get_by_role("button", name="History", exact=True).click()
    for _ in range(100):
        if held:
            break
        reviewer.wait_for_timeout(50)
    assert held, f"No history request intercepted: {pattern}"
    return held[0]


def release_history_response(held):
    route, response = held
    try:
        route.fulfill(response=response)
    except Error:
        # A newer request may already have canceled the old interception.
        pass


def test_live_list_stays_bounded(browser, base):
    reviewer, participant, _, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        rows = history.locator(".history-event")
        editor = participant.get_by_label("Code editor")
        editor.press_sequentially("x" * 250)
        expect(reviewer.get_by_label("Code editor")).to_have_text("x" * 250, timeout=15000)
        refresh = history.get_by_role("button", name="Refresh", exact=True)
        refresh.click()
        expect(refresh).to_be_enabled()
        history.get_by_role("slider", name="History detail").press("End")
        expect(rows.first).to_contain_text("Revision 250 ")
        expect(rows).to_have_count(50)
        requests = []

        def observe(request):
            url = urlparse(request.url)
            query = parse_qs(url.query)
            if url.path.endswith("/history/list") and query.get("detail") == ["revisions"] and not query.get("kind"):
                requests.append(request.url)

        reviewer.on("request", observe)
        for revision in range(251, 261):
            requests.clear()
            editor.press("y")
            expect(rows.first).to_contain_text(f"Revision {revision} ", timeout=8000)
            expect(rows).to_have_count(50)
            assert len(requests) == 1, (revision, len(requests))
        print("history_run OK: 50 rows and one list request through ten Live updates", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_close_with_initial_request_pending(browser, base, resource, local=False):
    reviewer, participant, endpoint, headers, _ = open_room(browser, base)
    try:
        editor = participant.get_by_label("Code editor")
        history = reviewer.get_by_role("complementary", name="Room history")
        rows = history.locator(".history-event")
        editor.fill("one")
        expect(rows.first).to_be_visible(timeout=10000)
        held = hold_history_response(reviewer, history, f"**/history/{resource}?*")
        try:
            editor.fill("two")
            expect(reviewer.get_by_label("Code editor")).to_have_text("two")
            if local:
                reviewer.get_by_role("button", name="Room actions").click()
                reviewer.get_by_role("button", name="End room", exact=True).click()
                reviewer.get_by_role("dialog", name="End room?").get_by_role("button", name="End room").click()
            else:
                assert reviewer.request.post(endpoint + "/close", headers=headers).ok
            expect(reviewer.get_by_label("Historical code")).to_have_text("two")
            expect(rows.first).to_be_visible()
            expect(history.get_by_role("button", name="Play", exact=True)).to_be_visible()
            expect(reviewer.get_by_role("region", name="History timeline")).to_be_visible()
            history.get_by_role("button", name="Diff", exact=True).click()
            diff = history.get_by_role("region", name="Revision diff")
            diff.get_by_label("From").fill("0")
            diff.get_by_role("button", name="Compare", exact=True).click()
            expect(diff.locator("pre .insert")).to_have_text("two")
        finally:
            release_history_response(held)
        expect(reviewer.get_by_label("Historical code")).to_have_text("two")
    finally:
        participant.context.close()
        reviewer.context.close()


def test_failed_final_list_can_retry(browser, base):
    reviewer, participant, endpoint, headers, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        participant.get_by_label("Code editor").fill("final")
        item = history.get_by_text("Sam · Episode", exact=True)
        expect(item).to_be_visible()
        reviewer.route("**/history/list?*", lambda route: route.fulfill(status=503))
        closed = reviewer.request.post(endpoint + "/close", headers=headers)
        assert closed.ok
        expect(history.get_by_text("Final history is unavailable.", exact=True)).to_be_visible()
        reviewer.unroute("**/history/list?*")
        refresh = history.get_by_role("button", name="Refresh", exact=True)
        with reviewer.expect_response(lambda response: "/history/list?" in response.url and response.ok) as retried:
            refresh.click()
        assert retried.value.json()["through_event_seq"] == closed.json()["final_event_seq"]
        expect(refresh).to_be_enabled()
        expect(reviewer.get_by_role("region", name="History timeline")).to_be_visible()
        expect(item).to_be_visible()
        expect(history.get_by_text("Final history is unavailable.", exact=True)).to_have_count(0)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_list_independent_of_details(browser, base):
    reviewer, participant, _, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        participant.get_by_label("Code editor").fill("sample")
        rows = history.locator(".history-event")
        expect(rows.first).to_be_visible(timeout=10000)
        for pattern in (
            "**/history/analytics?*",
            "**/history/revisions?*",
            "**/history/review?*",
            "**/history/list?*kind=run*",
        ):
            held = hold_history_response(reviewer, history, pattern)
            try:
                expect(rows.first).to_be_visible(timeout=2500)
                expect(history.get_by_role("button", name="Refresh", exact=True)).to_be_enabled()
                history.get_by_role("slider", name="History detail").press("End")
                expect(rows.first).to_contain_text("Revision 1 ")
                # Refresh can start a new load while the old details are still held.
                history.get_by_role("button", name="Refresh", exact=True).click()
                expect(history.get_by_role("button", name="Refresh", exact=True)).to_be_enabled()
            finally:
                release_history_response(held)
            history.get_by_role("slider", name="History detail").press("Home")
            expect(rows.first).to_contain_text("Episode")
        print("history_run OK: list and filters available during each delayed detail request", flush=True)
    finally:
        participant.context.close()
        reviewer.context.close()


def test_failed_diff_clears_previous_result(browser, base):
    reviewer, participant, _, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        participant.get_by_label("Code editor").fill("sample")
        history.get_by_role("button", name="Sam · Episode", exact=False).click()
        expect(reviewer.get_by_label("Historical code")).to_have_text("sample")
        history.get_by_role("button", name="Diff", exact=True).click()
        diff = history.get_by_role("region", name="Revision diff")
        compare = diff.get_by_role("button", name="Compare", exact=True)
        compare.click()
        expect(diff.locator("pre")).to_have_text("sample")
        diff.get_by_label("To").fill("2")
        compare.click()
        expect(diff.get_by_role("alert")).to_be_visible()
        expect(diff.locator("pre")).to_have_count(0)
        diff.get_by_label("To").fill("1")
        compare.click()
        expect(diff.locator("pre")).to_have_text("sample")
        reviewer.route("**/history/diff?*", lambda route: route.abort(), times=1)
        compare.click()
        expect(diff.get_by_role("alert")).to_have_text("Diff is unavailable.")
        expect(diff.locator("pre")).to_have_count(0)
        compare.click()
        expect(diff.locator("pre")).to_have_text("sample")
        print("history_run OK: failed comparisons clear previous output and can be retried", flush=True)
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
        test_playback_viewport(browser, base)
        test_live_list_stays_bounded(browser, base)
        test_close_with_initial_request_pending(browser, base, "analytics")
        test_close_with_initial_request_pending(browser, base, "list", local=True)
        test_failed_final_list_can_retry(browser, base)
        test_list_independent_of_details(browser, base)
        test_failed_diff_clears_previous_result(browser, base)
        test_history(browser, base)
        test_late_permission(browser, base)
