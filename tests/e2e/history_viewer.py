"""Exercise the local history viewer with an untrusted, synthetic v1 archive.

Run against a serving PotamPad build (BASE_URL) and optionally its downloaded
standalone HTML (--offline-file). No room or reviewer credentials are required.
"""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import re
from pathlib import Path
from uuid import UUID

from playwright.sync_api import expect, sync_playwright
from timeline_geometry import assert_timeline_geometry


ALIAS = "viewer-fixture"
INITIAL = "A"
FINAL = 'A😀!<img src="https://invalid.example/never-load">'
ACTOR = '019b3f00-0000-7000-8000-000000000003'
RUN = '019b3f00-0000-7000-8000-000000000004'
CLIENT = '019b3f00-0000-7000-8000-000000000005'
NOTE = '019b3f00-0000-7000-8000-000000000006'


def timestamp(seconds):
    return f"2026-01-02T00:00:{seconds:02d}Z"


def sealed_group(first, last, second, added, reason):
    return {
        "first_revision": first,
        "last_revision": last,
        "author": ACTOR,
        "type": "Inserted code",
        "started_at": timestamp(second),
        "ended_at": timestamp(second),
        "added": added,
        "deleted": 0,
        "op_count": last - first + 1,
        "end_reason": reason,
    }


def fixture():
    def event(seq, second, kind, **properties):
        return {
            "seq": seq,
            "recorded_at": timestamp(second),
            "type": kind,
            "participant_id": ACTOR,
            "actor_role": "reviewer",
            **properties,
        }

    def update(revision, start, insert):
        return {
            "revision": revision,
            "changes": [{"from": start, "to": start, "insert": insert}],
            "input_kind": "typing",
            "input_kind_source": "client",
        }

    archive = {
        "format": "potampad-history",
        "format_version": 1,
        "position_encoding": "utf-16",
        "line_ending": "LF",
        "exported_at": timestamp(8),
        "cut": {
            "through_event_seq": 7,
            "through_revision": 3,
            "room_status_at_cut": "closed",
        },
        "room": {"alias": ALIAS},
        "policy": {"analytics": {"edits_bucket_seconds": 1, "timeline_minor_tick_seconds": 1, "timeline_major_tick_seconds": 2}},
        "initial_document": {"revision": 0, "text": INITIAL, "language": "plaintext"},
        "final_document": {"revision": 3, "text": FINAL, "language": "python"},
        "participants": [{"id": ACTOR, "initial_display_name": "Test actor", "display_name_at_cut": "Test actor"}],
        "events": [
            event(1, 0, "room.created", payload={"initial_language": "plaintext"}),
            event(2, 1, "edit.accepted", updates=[update(1, 1, "😀"), update(2, 3, "!")]),
            event(3, 2, "document.language_changed", payload={"language": "python"}),
            event(4, 3, "execution.started", payload={"run_id": RUN, "revision": 2, "language": "python", "participant_id": ACTOR, "client_id": CLIENT, "deadline": timestamp(20)}),
            event(5, 4, "edit.accepted", updates=[update(3, 4, FINAL[3:])]),
            event(6, 5, "execution.finished", payload={"run_id": RUN, "status": "completed", "stdout": "<script>alert(1)</script>", "stderr": "", "duration_ms": 20}),
            event(7, 6, "room.closed"),
        ],
        "groups": [
            sealed_group(1, 2, 1, 2, "execution_started"),
            sealed_group(3, 3, 4, len(FINAL[3:]), "room_closed"),
        ],
        "pending_group": None,
        "review": {
            "through_event_seq": 7,
            "through_review_seq": 1,
            "notes": [{
                "id": NOTE, "version": 1, "review_seq": 1,
                "revision": 1, "event_seq": 2, "anchor_at": timestamp(1),
                "recorded_at": timestamp(6), "author_id": ACTOR, "author_name": "Test actor",
                "editor_id": ACTOR, "editor_name": "Test actor", "text": "First revision note",
            }],
            "note_changes": [],
            "intervals": [],
        },
    }
    return json.dumps(archive, ensure_ascii=False).encode("utf-8")


def temporal_fixture(*, zero_duration=False):
    archive = json.loads(fixture())
    edit_at, close_at = (0, 0) if zero_duration else (10, 30)
    archive["events"] = [archive["events"][0], archive["events"][1], archive["events"][-1]]
    archive["events"][1]["recorded_at"] = timestamp(edit_at)
    archive["events"][1]["updates"] = archive["events"][1]["updates"][:1]
    archive["events"][2].update(seq=3, recorded_at=timestamp(close_at))
    archive["cut"].update(through_event_seq=3, through_revision=1)
    archive["final_document"] = {"revision": 1, "language": "plaintext", "text": "A😀"}
    archive["groups"] = [sealed_group(1, 1, edit_at, 1, "room_closed")]
    archive["review"].update(through_event_seq=3, through_review_seq=0, notes=[])
    archive["exported_at"] = timestamp(close_at)
    archive["room"]["started_at"] = timestamp(0)
    return json.dumps(archive, ensure_ascii=False).encode("utf-8")


def choose(page, data=None):
    page.locator('input[type="file"]').set_input_files({
        "name": "history-fixture.json",
        "mimeType": "application/json",
        "buffer": data if data is not None else fixture(),
    })


def exercise(context, url, *, home=False, screenshot_dir=None, touch=False):
    page = context.new_page()
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    page.goto(url)
    if home:
        page.get_by_role("link", name="Open history file").click()
        assert page.url.endswith("/history")
    expect(page.get_by_role("heading", name="Open a history file")).to_be_visible()
    expect(page.get_by_role("button", name="Open JSON", exact=True)).to_have_count(0)
    expect(page.get_by_role("link", name="Download offline viewer", exact=True)).to_have_count(0)
    expect(page.get_by_role("link", name="PotamPad source on GitHub (opens in a new tab)")).to_be_visible()
    expect(page.get_by_role("button", name="Choose JSON file")).to_be_enabled(timeout=20000)
    page.wait_for_load_state("networkidle")
    if screenshot_dir:
        page.screenshot(path=screenshot_dir / "open.png")

    requests = []
    page.on("request", lambda request: requests.append(request.url) if request.url.startswith(("http://", "https://", "file:")) else None)
    choose(page)
    code = page.get_by_label("Historical code")
    expect(code).to_have_text(INITIAL)
    # Header uses the browser locale and Europe/Moscow's UTC+03 offset.
    local_start = page.evaluate("new Intl.DateTimeFormat(undefined, {hour:'numeric',minute:'2-digit',second:'2-digit'}).format(new Date('2026-01-02T00:00:00Z'))")
    assert local_start in ("3:00:00", "03:00:00")
    expect(page.locator(".room-summary p")).to_contain_text(local_start)
    expect(page.get_by_role("heading", name=ALIAS)).to_be_visible()
    expect(page.get_by_role("checkbox", name="Skip long pauses")).to_be_visible()
    expect(page.locator(".player-controls").get_by_role("checkbox", name="Skip long pauses")).to_be_visible()
    expect(page.locator(".viewer-footer").get_by_role("link")).to_have_attribute("href", "https://github.com/AlekseyLobanov/potampad")
    expect(page.get_by_text("Local only · Read-only", exact=True)).to_have_count(0)
    expect(page.get_by_role("link", name="Download offline viewer", exact=True)).to_have_count(0)
    supported = page.evaluate("""async () => {
      try { await crypto.subtle.importKey('raw', new Uint8Array(32), 'Ed25519', false, ['verify']); return true; }
      catch { return false; }
    }""")
    if supported:
        unsigned = page.get_by_role("button", name="Unsigned")
        expect(unsigned).to_be_visible()
        expect(unsigned).to_have_text("")
        unsigned.click()
        expect(page.get_by_role("dialog", name="File verification")).to_be_visible()
        page.get_by_role("button", name="Close", exact=True).click()
    else:
        expect(page.locator(".verification")).to_have_count(0)

    page.get_by_role("button", name="Next revision").click()
    expect(code).to_have_text("A😀")
    page.get_by_role("button", name="Next revision").click()
    expect(code).to_have_text("A😀!")
    page.get_by_role("button", name="Previous revision").click()
    expect(code).to_have_text("A😀")
    page.get_by_role("button", name="Notes", exact=True).click()
    page.get_by_role("region", name="History details").get_by_role("button", name="First revision note", exact=False).click()
    expect(code).to_have_text("A😀")
    page.get_by_text("Versions (1)", exact=True).click()
    expect(page.get_by_text("Version 1 · Test actor")).to_be_visible()
    page.get_by_role("button", name="History", exact=True).click()
    page.get_by_role("region", name="History details").get_by_role("button", name="Run · completed", exact=False).click()
    expect(code).to_have_text("A😀!")
    expect(page.get_by_label("Standard output")).to_have_text("<script>alert(1)</script>")
    page.get_by_role("button", name="Final", exact=True).click()
    expect(code).to_have_text(FINAL)
    with page.expect_download() as downloaded:
        page.get_by_role("button", name="Save code").click()
    assert downloaded.value.suggested_filename == ALIAS + "-r3.py"
    assert downloaded.value.path().read_text(encoding="utf-8") == FINAL
    page.get_by_role("button", name="Code size").click()
    expect(page.get_by_role("group", name="Document size by time")).to_be_visible()
    page.get_by_role("button", name="Summary", exact=True).click()
    expect(page.get_by_text("Duration", exact=True)).to_be_visible()
    expect(page.get_by_text("Participants", exact=True)).to_be_visible()
    expect(page.get_by_text("Unknown", exact=True)).to_have_count(4)
    page.get_by_role("button", name="Dark theme").click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    if screenshot_dir:
        page.screenshot(path=screenshot_dir / "summary.png")

    page.get_by_role("button", name="Editor settings").click()
    settings = page.get_by_role("dialog", name="Editor settings")
    settings.get_by_label("Font", exact=True).select_option("Fira Code")
    settings.get_by_label("Font size").select_option("18")
    settings.get_by_label("Tab size").select_option("8")
    settings.get_by_label("Word wrap").uncheck()
    settings.get_by_role("button", name="Save").click()
    expect(code).to_have_text(FINAL)
    assert page.evaluate("JSON.parse(localStorage.getItem('potampad-editor'))") == {
        "fontFamily": "Fira Code", "fontSize": 18, "tabSize": 8, "wrap": False,
    }

    split = page.get_by_role("separator", name="Resize code and history panels")
    previous_width = float(split.get_attribute("aria-valuenow"))
    split.focus()
    split.press("ArrowLeft")
    expect(split).to_have_attribute("aria-valuenow", str(int(previous_width + 16)))
    box = split.bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + 50)
    page.mouse.down()
    page.mouse.move(box["x"] + box["width"] / 2 - 60, box["y"] + 50)
    page.mouse.up()
    assert float(split.get_attribute("aria-valuenow")) > previous_width + 16
    timeline_split = page.get_by_role("separator", name="Resize timeline")
    previous_height = float(timeline_split.get_attribute("aria-valuenow"))
    timeline_split.focus()
    timeline_split.press("ArrowUp")
    expect(timeline_split).to_have_attribute("aria-valuenow", str(int(previous_height + 16)))
    if screenshot_dir:
        page.screenshot(path=screenshot_dir / "resized.png")

    page.get_by_role("button", name="History", exact=True).click()
    page.get_by_label("Playback speed").select_option("5")
    page.get_by_role("button", name="Play", exact=True).click()
    expect(page.get_by_role("button", name="Pause", exact=True)).to_be_visible()
    page.get_by_label("Playback speed").select_option("30")
    expect(page.get_by_role("button", name="Play", exact=True)).to_be_visible(timeout=5000)
    expect(code).to_have_text(FINAL)

    # No app-origin or untrusted URL requests are made on file import, language
    # changes, playback, code download, settings, or rendering imported HTML.
    assert not requests, requests
    assert not page_errors, page_errors
    assert page.evaluate("[...Object.values(localStorage), ...Object.values(sessionStorage)].every(value => !value.includes('First revision note') && !value.includes('never-load'))")
    assert page.url == (url.rstrip("/") + "/history" if home else url)
    saved_dimensions = page.evaluate("JSON.parse(localStorage.getItem('potampad-history-layout'))")

    page.reload()
    expect(page.get_by_role("button", name="Choose JSON file")).to_be_enabled(timeout=20000)
    choose(page)
    expect(code).to_have_text(INITIAL)
    expect(split).to_have_attribute("aria-valuenow", str(int(saved_dimensions["historyWidth"])))
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(split).to_have_attribute("aria-orientation", "horizontal")
    if touch:
        split.scroll_into_view_if_needed()
        size = float(split.get_attribute("aria-valuenow"))
        box = split.bounding_box()
        x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        session = context.new_cdp_session(page)
        session.send("Emulation.setTouchEmulationEnabled", {"enabled": True})
        session.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
        session.send("Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y + 32}]})
        session.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
        expect(split).to_have_attribute("aria-valuenow", str(int(size + 32)))
        session.detach()
    page.get_by_role("button", name="Final", exact=True).click()
    expect(code).to_have_text(FINAL)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    if screenshot_dir:
        page.screenshot(path=screenshot_dir / "mobile.png", full_page=True)

    choose(page, b"{bad JSON}")
    expect(page.get_by_role("alert")).to_be_visible()
    expect(code).to_have_count(0)
    transfer = page.evaluate_handle("""data => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], 'dropped.json', {type: 'application/json'}));
      return transfer;
    }""", fixture().decode("utf-8"))
    page.locator(".drop-zone").dispatch_event("drop", {"dataTransfer": transfer})
    expect(code).to_have_text(INITIAL)
    expect(page.get_by_text("dropped.json", exact=True)).to_be_visible()
    assert not page_errors, page_errors
    page.close()


def exercise_temporal(context, url, *, screenshot_dir=None):
    """The slider tracks clock time between durable events, including frame gaps."""
    page = context.new_page()
    page_errors = []
    page.on("pageerror", lambda error: page_errors.append(str(error)))
    start = datetime(2026, 1, 2, tzinfo=timezone.utc)
    page.clock.install(time=start)
    page.goto(url)
    expect(page.get_by_role("button", name="Choose JSON file")).to_be_enabled(timeout=20000)
    choose(page, temporal_fixture())
    slider = page.get_by_role("slider", name="Playback time")
    code = page.get_by_label("Historical code")
    closed = page.get_by_role("region", name="History details").get_by_role("button", name="Room closed", exact=False)
    expect(code).to_have_text(INITIAL)
    expect(slider).to_be_visible()
    page.clock.pause_at(start + timedelta(minutes=2))

    def seek(ms):
        slider.evaluate("(el, value) => { el.value = String(value); el.dispatchEvent(new Event('input', {bubbles:true})); }", ms)
        expect(slider).to_have_value(str(ms))

    def click(name):
        page.get_by_role("button", name=name, exact=True).evaluate("el => el.click()")

    def clock_near(ms):
        # requestAnimationFrame may lag the monotonic clock by one frame.
        assert abs(int(slider.input_value()) - ms) <= 35, slider.input_value()

    seek(19_000)
    expect(slider).to_have_attribute("aria-valuetext", "00:19 / 00:30")
    axis = page.locator(".timeline .axis time")
    start_label, end_label = page.evaluate("""() => {
      const format = new Intl.DateTimeFormat(undefined, {hour:'2-digit',minute:'2-digit',second:'2-digit'});
      return [format.format(new Date('2026-01-02T00:00:00Z')), format.format(new Date('2026-01-02T00:00:30Z'))];
    }""")
    expect(axis.first).to_have_text(start_label)
    expect(axis.last).to_have_text(end_label)
    expect(code).to_have_text("A😀")
    if screenshot_dir:
        page.screenshot(path=screenshot_dir / "playback-19s.png")
    click("Play")
    page.clock.run_for(1050)
    clock_near(20_050)
    expect(slider).to_have_attribute("aria-valuetext", "00:20 / 00:30")
    page.clock.run_for(9900)
    expect(closed).to_have_attribute("aria-pressed", "false")
    expect(page.get_by_role("button", name="Pause", exact=True)).to_be_visible()
    page.clock.run_for(75)
    expect(slider).to_have_value("30000")
    expect(closed).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("button", name="Play", exact=True)).to_be_visible()

    seek(19_000)
    click("Play")
    page.clock.run_for(1000)
    click("Pause")
    expect(slider).to_have_value("20000")
    page.clock.fast_forward(5000)
    expect(slider).to_have_value("20000")
    click("Play")
    page.clock.run_for(500)
    # Change speed while a gap remains. The next 500 ms advance 1 second.
    page.get_by_label("Playback speed").evaluate("el => { el.value='2'; el.dispatchEvent(new Event('change', {bubbles:true})); }")
    page.clock.run_for(500)
    clock_near(21_500)
    seek(24_000)
    expect(page.get_by_role("button", name="Play", exact=True)).to_be_visible()
    page.clock.fast_forward(1000)
    expect(slider).to_have_value("24000")
    click("Play")
    # A browser that misses rendering frames (e.g. background tabs) catches up
    # using the monotonic clock instead of replaying one timer per frame.
    other = context.new_page()
    other.goto("about:blank")
    other.bring_to_front()
    page.clock.fast_forward(2000)
    page.bring_to_front()
    other.close()
    page.clock.run_for(16)
    clock_near(28_032)
    click("Final")
    expect(slider).to_have_value("30000")
    click("Play")
    page.clock.run_for(500)
    clock_near(1000)
    expect(code).to_have_text(INITIAL)

    # Opening another file retires the previous playback and consumes tied
    # events even in a journal whose entire duration is zero.
    choose(page, temporal_fixture(zero_duration=True))
    expect(slider).to_be_disabled()
    expect(code).to_have_text(INITIAL)
    page.clock.fast_forward(5000)
    expect(code).to_have_text(INITIAL)
    click("Play")
    expect(code).to_have_text("A😀")
    expect(page.get_by_role("button", name="Play", exact=True)).to_be_visible()
    assert not page_errors, page_errors
    page.close()


def exercise_groups(context, url):
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url)
    page.wait_for_load_state("networkidle")
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    archive = json.loads(fixture())
    note = archive["review"]["notes"][0]
    note.update(revision=2, event_seq=4, anchor_at=timestamp(3), text="<img src=x onerror=alert(1)>")
    choose(page, json.dumps(archive).encode())
    slider = page.get_by_role("slider", name="Playback time")
    expect(slider).to_be_visible()
    for width in (390, 800, 1400):
        page.set_viewport_size({"width": width, "height": 1000})
        group = page.get_by_role("button", name="1 run · 1 note", exact=True)
        expect(group).to_be_visible()
        group.hover()
        popup = page.get_by_role("dialog", name="Timeline events")
        expect(popup).to_be_visible()
        group.click()
        row = popup.get_by_role("button", name="Review note ·", exact=False)
        row.hover()
        expect(slider).to_have_value("0")
        expect(popup.locator("img")).to_have_count(0)
        page.locator(".axis button").first.click()
        expect(popup).to_be_visible()
        expect(page.locator(".axis button").first).to_have_text("00:01")
        box = popup.bounding_box()
        assert 0 <= box["x"] <= width - box["width"] + 0.5
        assert 0 <= box["y"] <= 1000 - box["height"] + 0.5

        expect(popup.locator(".event time").first).to_have_text("00:03")
        page.locator(".axis button").first.click()
        expect(popup).to_be_visible()
        row.click()
        expect(page.get_by_label("Historical code")).to_have_text("A😀!")
        popup.get_by_role("button", name="Run ·", exact=False).click()
        expect(page.get_by_label("Standard output")).to_have_text("<script>alert(1)</script>")
        expect(popup).to_be_visible()
        page.keyboard.press("Escape")
        expect(popup).not_to_be_visible()
        page.get_by_role("button", name="Separate run and note tracks").click()
        expect(page.locator(".marker-rail")).to_have_count(2)
        page.get_by_role("button", name="Group interval frame").click()
        slider.click(position={"x": 15, "y": 7})
        page.get_by_role("button", name="Final", exact=True).click()
        expect(page.get_by_label("Historical code")).to_have_text(FINAL)
        slider.press("Home")
        expect(slider).to_have_value("0")
        page.get_by_role("button", name="Separate run and note tracks").click()
        page.get_by_role("button", name="Group interval frame").click()
    assert not errors, errors
    assert not requests, requests
    page.close()


def dense_layout_fixture():
    archive = json.loads(fixture())
    templates = archive["events"]
    origin = datetime(2026, 1, 2, tzinfo=timezone.utc)

    def stamp(second):
        return (origin + timedelta(seconds=second)).isoformat()

    events = [templates[0]]
    groups = []
    code = INITIAL
    archive["policy"]["analytics"]["edits_bucket_seconds"] = 60
    for i in range(24):
        at = 60 * i + 1
        insert = "x" * (800 if i < 2 else 1)
        event = dict(templates[1], seq=len(events) + 1, recorded_at=stamp(at), updates=[{
            "revision": i + 1, "changes": [{"from": len(code), "to": len(code), "insert": insert}],
            "input_kind": "paste", "input_kind_source": "client",
        }])
        events.append(event)
        groups.append(dict(sealed_group(i + 1, i + 1, 1, len(insert), "operation"),
                           started_at=stamp(at), ended_at=stamp(at)))
        code += insert
    notes = []
    for i in range(30):
        at = 2400 + 5 * i
        run_id = str(UUID(int=UUID(RUN).int + i + 1))
        start = dict(templates[3], seq=len(events) + 1, recorded_at=stamp(at),
                     payload=dict(templates[3]["payload"], run_id=run_id, revision=24, language="plaintext", deadline=stamp(at + 20)))
        events.append(start)
        if i < 8:
            notes.append(dict(archive["review"]["notes"][0],
                              id=str(UUID(int=UUID(NOTE).int + 100 + i)), review_seq=i + 1,
                              revision=24, event_seq=start["seq"], anchor_at=stamp(at),
                              recorded_at=stamp(at), text="Synthetic note"))
        events.append(dict(templates[5], seq=len(events) + 1, recorded_at=stamp(at + 1),
                           payload=dict(templates[5]["payload"], run_id=run_id,
                                        status="error" if i % 5 == 0 else "completed")))
    events.append(dict(templates[-1], seq=len(events) + 1, recorded_at=stamp(5400)))
    changed = dict(notes[0], version=2, review_seq=9, recorded_at=stamp(5401),
                   before=notes[0]["text"], text="Late note " * 40)
    notes[0] = changed
    archive.update(events=events, groups=groups, exported_at=stamp(5402),
                   final_document={"revision": 24, "text": code, "language": "plaintext"},
                   cut=dict(archive["cut"], through_event_seq=len(events), through_revision=24))
    intervals = [
        {"id": str(UUID(int=UUID(NOTE).int + 200 + i)), "participant_id": ACTOR,
         "client_id": CLIENT, "display_name": "Test actor", "kind": kind,
         "source": "server" if kind == "room_connection_lost" else "browser",
         "started_at": stamp(at), "ended_at": stamp(at + 200),
         "observed_at": stamp(at), "finished": True, "review_seq": 10 + i}
        for i, (kind, at) in enumerate((("page_hidden", 300), ("window_unfocused", 900),
                                       ("room_connection_lost", 1200)))
    ]
    archive["review"].update(through_event_seq=len(events), through_review_seq=12,
                             notes=notes, note_changes=[changed], intervals=intervals)
    return json.dumps(archive).encode()


def assert_context_interaction(page, timeline, slider):
    overlay = timeline.locator(".context-overlay")
    expect(overlay).to_have_class(re.compile(r"\bscrollable\b"))
    expect(overlay.locator(".context-row")).to_have_count(3)
    first = overlay.get_by_role("button", name="Page hidden", exact=False)
    first.hover()
    tooltip = timeline.get_by_role("tooltip")
    expect(tooltip).to_contain_text("Page hidden")
    page.mouse.wheel(0, 100)
    page.wait_for_function("() => document.querySelector('.context-overlay').scrollTop > 0")
    overlay.evaluate("element => element.scrollTop = 0")
    slider.scroll_into_view_if_needed()
    bar = timeline.locator(".edit-added").first
    rect = bar.bounding_box()
    x, y = rect["x"] + rect["width"] / 2, rect["y"] + rect["height"] / 2
    assert page.evaluate("([x,y]) => document.elementFromPoint(x,y) instanceof SVGElement", [x,y])
    page.mouse.move(x, y)
    expect(tooltip).to_contain_text("Total: 800")
    page.mouse.wheel(0, 100)
    page.wait_for_function("() => document.querySelector('.context-overlay').scrollTop > 0")
    expect(tooltip).to_contain_text("Total: 800")
    # Keyboard focus must scroll the real button into view, and its own tooltip
    # and selection must remain accessible while transparent chart space is live.
    last = overlay.get_by_role("button", name="Room connection lost", exact=False)
    last.focus()
    expect(last).to_be_focused()
    expect(tooltip).to_contain_text("Room connection lost")
    last.click()
    expect(page.locator(".code-head")).to_contain_text("r20 / 24")
    slider.press("Home")
    overlay.evaluate("element => element.scrollTop = 0")
    bar.hover()
    expect(tooltip).to_contain_text("Total: 800")


def exercise_dense_layout(context, url):
    page = context.new_page()
    page.goto(url)
    choose(page, dense_layout_fixture())
    timeline = page.get_by_role("region", name="History timeline")
    slider = page.get_by_role("slider", name="Playback time")
    expect(slider).to_be_visible()
    for width in (320, 390, 1400):
        page.set_viewport_size({"width": width, "height": 1000})
        expect(timeline.locator(".peak-labels")).to_be_visible()
        for separate in (False, True):
            if separate:
                timeline.get_by_role("button", name="Separate run and note tracks").click()
            expect(timeline.locator(".marker-rail")).to_have_count(2 if separate else 1)
            assert_timeline_geometry(timeline)
            timeline.locator(".later-notes summary").click()
            assert_timeline_geometry(timeline)
            if width in (390, 1400) and separate:
                assert_context_interaction(page, timeline, slider)
            if width == 320 and separate:
                resize = page.get_by_role("separator", name="Resize timeline")
                resize.press("Home")
                height = round(page.locator(".timeline-card").bounding_box()["height"])
                expect(resize).to_have_attribute("aria-valuenow", str(height))
                resize.press("ArrowUp")
                expect(resize).to_have_attribute("aria-valuenow", str(height + 16))
                assert_timeline_geometry(timeline)
                resize.press("Home")
            timeline.locator(".later-notes summary").click()
            if not separate:
                group = timeline.get_by_role("button", name="30 runs · 8 notes", exact=True)
                group.click()
                popup = page.get_by_role("dialog", name="Timeline events")
                expect(popup.get_by_role("button", name="All 38", exact=True)).to_be_visible()
                expect(popup.get_by_role("button", name="Errors 6", exact=True)).to_be_visible()
                anchor_box, popup_box = group.bounding_box(), popup.bounding_box()
                assert popup_box["y"] + popup_box["height"] <= anchor_box["y"] + 0.5
                if width == 390:
                    page.keyboard.press("Escape")
                    page.set_viewport_size({"width": width, "height": 350})
                    group.scroll_into_view_if_needed()
                    group.click()
                    expect(popup).to_be_visible()
                    listing = popup.locator(".event-list")
                    listing.evaluate("element => element.scrollTop = element.scrollHeight")
                    expect(popup.locator(".event").last).to_be_in_viewport()
                    page.keyboard.press("Escape")
                    page.set_viewport_size({"width": width, "height": 1000})
                    group.click()
                popup.get_by_role("button", name="Notes 8", exact=True).click()
                expect(popup.locator(".event")).to_have_count(8)
                page.keyboard.press("Escape")
        timeline.get_by_role("button", name="Separate run and note tracks").click()
    page.close()


def distributed_fixture(*, run_count=60, spacing=90, mixed=True):
    archive = json.loads(fixture())
    templates = archive["events"]
    origin = datetime(2026, 1, 2, tzinfo=timezone.utc)
    stamp = lambda seconds: (origin + timedelta(seconds=seconds)).isoformat()
    events = [templates[0]]
    notes = []
    for i in range(run_count):
        at = 5 + i * spacing
        run_id = str(UUID(int=UUID(RUN).int + i + 1))
        start = dict(templates[3], seq=len(events) + 1, recorded_at=stamp(at),
                     payload=dict(templates[3]["payload"], run_id=run_id, revision=0,
                                  language="plaintext", deadline=stamp(at + 20)))
        events.append(start)
        if mixed and i % 2 == 0:
            notes.append(dict(archive["review"]["notes"][0],
                              id=str(UUID(int=UUID(NOTE).int + 100 + i)),
                              review_seq=len(notes) + 1, revision=0, event_seq=start["seq"],
                              anchor_at=stamp(at), recorded_at=stamp(at + 1), text="Synthetic review note"))
        events.append(dict(templates[5], seq=len(events) + 1, recorded_at=stamp(at + 1),
                           payload=dict(templates[5]["payload"], run_id=run_id)))
    events.append(dict(templates[-1], seq=len(events) + 1, recorded_at=stamp(5400)))
    archive.update(events=events, groups=[], exported_at=stamp(5401),
                   final_document=archive["initial_document"],
                   cut=dict(archive["cut"], through_event_seq=len(events), through_revision=0))
    archive["review"].update(through_event_seq=len(events), through_review_seq=len(notes), notes=notes)
    return json.dumps(archive).encode()


def exercise_distributed_groups(context, url):
    page = context.new_page()
    page.goto(url)
    choose(page, distributed_fixture())
    timeline = page.get_by_role("region", name="History timeline")
    expect(page.get_by_role("slider", name="Playback time")).to_be_visible()
    toggle = timeline.get_by_role("button", name="Group interval frame")
    for width in (390, 800, 1400):
        page.set_viewport_size({"width": width, "height": 1000})
        for span in (False, True):
            if span:
                toggle.click()
            groups = timeline.locator(".marker.group")
            expect(groups.first).to_be_visible()
            assert groups.count() >= 3
            assert_timeline_geometry(timeline)
            rail_width = timeline.locator(".marker-rail").bounding_box()["width"]
            assert all(box["width"] < rail_width / 2 for box in
                       [group.bounding_box() for group in groups.all()])
            if span and width == 800:
                for group in (groups.first, groups.last):
                    group.click()
                    popup = page.get_by_role("dialog", name="Timeline events")
                    expect(popup).to_be_visible()
                    assert popup.locator(".event").count() < 45
                    page.keyboard.press("Escape")
        toggle.click()
    choose(page, distributed_fixture(run_count=360, spacing=15, mixed=False))
    page.set_viewport_size({"width": 880, "height": 1000})
    expect(timeline.locator(".marker.group").first).to_be_visible()
    toggle.click()
    groups = timeline.locator(".marker.group")
    assert groups.count() >= 5
    assert sum(map(int, groups.all_text_contents())) + timeline.locator(".marker:not(.group)").count() == 360
    assert_timeline_geometry(timeline)
    page.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.environ.get("BASE_URL"))
    parser.add_argument("--offline-file", type=Path)
    parser.add_argument("--engine", choices=("chromium", "firefox", "webkit"), default="chromium")
    parser.add_argument("--executable", type=Path)
    parser.add_argument("--screenshots", type=Path)
    args = parser.parse_args()
    if not args.base_url and not args.offline_file:
        parser.error("Set BASE_URL or --offline-file")
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    launch = {"executable_path": args.executable} if args.executable else {}
    with sync_playwright() as playwright:
        browser = getattr(playwright, args.engine).launch(**launch)
        context_options = {"viewport": {"width": 1366, "height": 860}, "locale": "en-GB", "timezone_id": "Europe/Moscow"}
        # The temporal exercise pauses the context clock; run real-time hover checks first.
        if args.base_url:
            with browser.new_context(**context_options) as context:
                exercise(context, args.base_url.rstrip("/"), home=True, screenshot_dir=args.screenshots, touch=args.engine == "chromium")
                exercise_groups(context, args.base_url.rstrip("/") + "/history")
                exercise_dense_layout(context, args.base_url.rstrip("/") + "/history")
                exercise_distributed_groups(context, args.base_url.rstrip("/") + "/history")
                exercise_temporal(context, args.base_url.rstrip("/") + "/history", screenshot_dir=args.screenshots)
            print(f"{args.engine}: served history viewer PASS", flush=True)
        if args.offline_file:
            with browser.new_context(offline=True, **context_options) as context:
                exercise(context, args.offline_file.resolve().as_uri(), screenshot_dir=args.screenshots, touch=args.engine == "chromium")
                exercise_groups(context, args.offline_file.resolve().as_uri())
                exercise_dense_layout(context, args.offline_file.resolve().as_uri())
                exercise_distributed_groups(context, args.offline_file.resolve().as_uri())
                exercise_temporal(context, args.offline_file.resolve().as_uri(), screenshot_dir=args.screenshots)
            print(f"{args.engine}: standalone offline history viewer PASS", flush=True)
        browser.close()


if __name__ == "__main__":
    main()
