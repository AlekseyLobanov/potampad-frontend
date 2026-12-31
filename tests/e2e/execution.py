"""Live execution smoke check using two independent Chromium browsers."""
import json
import os
import re
import sys
from time import sleep
from uuid import uuid4
from urllib.parse import urljoin, urlsplit

from playwright.sync_api import expect, sync_playwright


RUNTIME_MANIFEST = re.compile(r"/runtime/(?:manifest\.json|manifests/[a-f0-9]{64}\.json)(?:\?.*)?$")

BLOCK_ROOM_WEBSOCKET = r"""() => {
      if (window.roomWebSocketBlocked) return;
      window.roomWebSocketBlocked = true;
      window.WebSocket = class extends window.WebSocket {
        constructor(url, ...args) {
          if (/\/api\/v1\/rooms\/[^/]+\/ws$/.test(new URL(url, location.href).pathname)) {
            throw new DOMException('Room WebSocket unavailable', 'NetworkError');
          }
          super(url, ...args);
        }
      };
    }"""
OBSERVE_EXECUTION = r"""
      (() => {
        window.executionWire = new Set();
        const isExecution = type => typeof type === 'string' && type.startsWith('execution.');
        const oldFetch = window.fetch.bind(window);
        window.fetch = async (...args) => {
          const response = await oldFetch(...args);
          if (response.ok && /\/sync\?/.test(String(args[0]))) {
            void response.clone().json().then(page => {
              if (page.events.some(event => isExecution(event.type))) window.executionWire.add('http');
            });
          }
          return response;
        };
        window.EventSource = class extends window.EventSource {
          constructor(...args) {
            super(...args);
            for (const type of ['execution.started', 'execution.finished']) {
              this.addEventListener(type, () => window.executionWire.add('sse'));
            }
          }
        };
      })();
    """


def disable_room_websocket(page):
    # Also affect the current document when testing an in-place fallback.
    page.add_init_script(f"({BLOCK_ROOM_WEBSOCKET})()")
    page.evaluate(BLOCK_ROOM_WEBSOCKET)


def configure_transport(target, mode):
    target.add_init_script(OBSERVE_EXECUTION)
    if mode != "ws":
        target.add_init_script(f"({BLOCK_ROOM_WEBSOCKET})()")
    if mode == "http":
        target.route("**/api/v1/rooms/*/events?*", lambda route: route.abort())


def observe_execution(page, mode, observed):
    def websocket(socket):
        if mode == "ws":
            socket.on(
                "framereceived",
                lambda frame: observed.add("ws")
                if isinstance(frame, str) and "execution.finished" in frame
                else None,
            )

    page.on("websocket", websocket)


def configure(page, mode, observed):
    configure_transport(page, mode)
    observe_execution(page, mode, observed)


def observed_delivery(page, mode, observed):
    if mode == "ws":
        assert "ws" in observed
    else:
        page.wait_for_function("mode => window.executionWire.has(mode)", arg=mode, timeout=10000)


def replay_runs(archive):
    document = archive["initial_document"]["text"]
    result = {}
    for event in archive["events"]:
        kind = event["type"]
        if kind == "edit.accepted":
            for update in event["updates"]:
                for change in reversed(update["changes"]):
                    start, end = change["from"], change["to"]
                    encoded = document.encode("utf-16-le")
                    replacement = change["insert"].encode("utf-16-le")
                    document = (encoded[:start * 2] + replacement + encoded[end * 2:]).decode("utf-16-le")
        elif kind == "execution.started":
            assert event["payload"]["run_id"] not in result
            result[event["payload"]["run_id"]] = {"source": document, "result": None}
        elif kind == "execution.finished":
            run = result[event["payload"]["run_id"]]
            assert run["result"] is None
            run["result"] = event["payload"]
    return result


def test_river_execution(base, mode):
    alias = "execution-" + uuid4().hex[:15]
    endpoint = f"{base}/api/v1/rooms/{alias}"
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    with sync_playwright() as playwright:
        reviewer_browser = playwright.chromium.launch()
        participant_browser = playwright.chromium.launch()
        reviewer_context = reviewer_browser.new_context(viewport={"width": 1360, "height": 900}, color_scheme="dark")
        reviewer = reviewer_context.new_page()
        participant_context = participant_browser.new_context(viewport={"width": 390, "height": 780}, color_scheme="light")
        participant = participant_context.new_page()
        observed = (set(), set(), set())
        reviewer_assets = []
        configure(reviewer, mode, observed[0])
        configure(participant, mode, observed[1])

        response = reviewer.request.post(f"{base}/api/v1/rooms", data={"alias": alias, "display_name": "Alex"}, headers=headers)
        assert response.status == 201, response.status
        for page in (reviewer, participant):
            page.goto(f"{base}/r/{alias}")
            if page is participant:
                page.get_by_label("Display name").fill("Sam")
                page.get_by_role("button", name="Join room", exact=True).click()
            expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
            expect(page.get_by_role("button", name="Run", exact=True)).to_have_count(0)
        reviewer.get_by_role("button", name="Room actions").click()
        execution = reviewer.get_by_role("switch", name="Code execution")
        expect(execution).not_to_be_checked()
        execution.press("Space")
        expect(execution).to_be_checked()
        expect(execution).to_be_visible()
        execution.press("Escape")
        reviewer.route(RUNTIME_MANIFEST, lambda route: route.abort())
        reviewer.get_by_role("button", name="Run", exact=True).click()
        expect(reviewer.get_by_text("Run unavailable", exact=True)).to_be_visible()
        reviewer.unroute(RUNTIME_MANIFEST)
        reviewer.on("request", lambda request: reviewer_assets.append(request.url) if "/runtime/" in request.url else None)

        contender = reviewer_context.new_page()
        held_manifest = []
        contender.route(RUNTIME_MANIFEST, lambda route: held_manifest.append(route))
        contender.goto(f"{base}/r/{alias}")
        expect(contender.get_by_text("Synced", exact=True)).to_be_visible()
        with contender.expect_request(RUNTIME_MANIFEST):
            contender.get_by_role("button", name="Run", exact=True).click()

        run = participant.get_by_role("button", name="Run", exact=True)
        expect(run).to_be_enabled(timeout=15000)
        editor = participant.get_by_label("Code editor")
        source = "import js\nassert not any(hasattr(js, name) for name in ('fetch', 'parent', 'Worker'))\nprint('collaborative hello')"
        editor.fill(source)
        run.click()
        for page in (reviewer, participant):
            expect(page.get_by_label("Standard output")).to_have_text("collaborative hello", timeout=25000)
        expect(reviewer.locator(".run-author")).to_have_text("Sam")
        expect(reviewer.get_by_text("Run unavailable", exact=True)).to_have_count(0)
        expect(contender.get_by_label("Standard output")).to_have_text("collaborative hello", timeout=25000)
        expect(contender.get_by_text("Preparing runtime for your run", exact=True)).to_be_visible()
        assert len(held_manifest) == 1
        held_manifest[0].abort()
        expect(contender.get_by_text("Your run:", exact=False)).to_be_visible()
        expect(contender.locator(".run-author")).to_have_text("Sam")
        expect(contender.locator(".run-status")).to_have_text("Completed")
        contender.locator(".run-summary").click()
        expect(contender.locator(".first-line")).to_have_text("collaborative hello")
        contender.close()
        expect(reviewer.get_by_role("button", name="Run", exact=True)).to_be_enabled()
        expect(participant.get_by_label("Output", exact=True)).to_be_visible()

        sleep(1.05)
        editor.fill("while True: pass")
        # Keep the last edit and the run on different displayed seconds.
        sleep(1.1)
        run.click()
        expect(reviewer.get_by_text("Running", exact=True)).to_be_visible(timeout=20000)
        late = participant_context.new_page()
        late_mode = "http" if mode != "http" else "sse"
        configure(late, late_mode, observed[2])
        late.goto(f"{base}/r/{alias}")
        expect(late.get_by_text("Running", exact=True)).to_be_visible(timeout=5000)
        expect(late.get_by_text("collaborative hello", exact=True)).to_have_count(0)
        reviewer.get_by_role("button", name="Stop", exact=True).click()
        expect(late.get_by_text("Stopped", exact=True)).to_be_visible(timeout=15000)
        expect(participant.get_by_text("Stopped", exact=True)).to_be_visible(timeout=15000)

        archive = reviewer.request.get(endpoint + "/history/export")
        assert archive.ok, archive.status
        events = archive.json()["events"]
        assert reviewer_assets == [], reviewer_assets
        starts = [event for event in events if event["type"] == "execution.started"]
        finishes = [event for event in events if event["type"] == "execution.finished"]
        assert len(starts) == 2 and len(finishes) == 2
        assert "finish_token" not in json.dumps(events)
        assert [event["payload"]["status"] for event in finishes] == ["completed", "stopped"]
        replayed = list(replay_runs(archive.json()).values())
        assert [run["source"] for run in replayed] == [source, "while True: pass"]
        assert replayed[0]["result"]["stdout"] == "collaborative hello\n"
        assert participant.request.get(endpoint + "/history/feed?kind=run").status == 403
        observed_delivery(reviewer, mode, observed[0])
        observed_delivery(participant, mode, observed[1])
        observed_delivery(late, late_mode, observed[2])

        if not reviewer.get_by_role("complementary", name="Room history").is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        reviewer.get_by_role("button", name="Refresh", exact=True).click()
        reviewer.get_by_role("button", name="Runs", exact=True).click()
        history = reviewer.get_by_role("complementary", name="Room history")
        cards = history.get_by_role("button", name="Run ·", exact=False)
        expect(cards).to_have_count(2, timeout=10000)
        expect(cards.first).to_contain_text(f"Revision {starts[-1]['payload']['revision']}")
        last_edit = max(event["recorded_at"] for event in events if event["type"] == "edit.accepted")
        last_edit_label = reviewer.evaluate(
            """stamp => new Intl.DateTimeFormat(undefined, {
              hour: '2-digit', minute: '2-digit'
            }).format(new Date(stamp))""",
            last_edit,
        )
        expect(reviewer.get_by_label("History timeline").locator(".axis time").last).to_have_text(last_edit_label)
        cards.last.click()
        expect(reviewer.get_by_label("Standard output")).to_have_text("collaborative hello")
        reviewer.get_by_role("button", name="Back to live", exact=True).first.click()
        expect(reviewer.get_by_text("Stopped", exact=True)).to_be_visible()
        sleep(1.05)
        run.click()
        expect(reviewer.get_by_text("Running", exact=True)).to_be_visible(timeout=20000)
        reviewer.get_by_role("button", name="Room actions").click()
        execution.click()
        expect(execution).not_to_be_checked()
        expect(execution).to_be_visible()
        expect(participant.get_by_role("button", name="Run", exact=True)).to_have_count(0)
        expect(participant.get_by_label("Output", exact=True)).to_have_count(0)
        execution.click()
        expect(execution).to_be_checked()
        execution.press("Escape")
        expect(run).to_be_enabled(timeout=15000)
        sleep(1.05)
        run.click()
        expect(reviewer.get_by_text("Running", exact=True)).to_be_visible(timeout=20000)
        participant.context.set_offline(True)
        expect(reviewer.get_by_text("Interrupted", exact=True)).to_be_visible(timeout=12000)
        if mode == "ws":
            disable_room_websocket(participant)
        elif mode == "sse":
            participant.route("**/api/v1/rooms/*/events?*", lambda route: route.abort())
        participant.context.set_offline(False)
        expect(participant.get_by_text("Interrupted", exact=True)).to_be_visible(timeout=12000)
        assert reviewer.request.post(endpoint + "/close", headers=headers).ok
        final_archive = reviewer.request.get(endpoint + "/history/export")
        assert final_archive.ok
        final_events = final_archive.json()["events"]
        assert final_events[-1]["type"] == "room.closed"
        assert [event["type"] for event in final_events[-3:]] == ["execution.started", "execution.finished", "room.closed"]
        assert final_events[-2]["payload"]["status"] == "interrupted"
        assert [event["payload"]["status"] for event in final_events if event["type"] == "execution.finished"] == [
            "completed", "stopped", "interrupted", "interrupted",
        ]
        expect(participant.get_by_text("This room has ended.", exact=False).first).to_be_visible(timeout=10000)
        participant_browser.close()
        reviewer_browser.close()
        print(f"execution OK: {mode}", flush=True)


def test_python_teaching_blocks(base, mode):
    """Explicit classroom gate; default execution scenarios remain unchanged."""
    token = os.environ.get("POTAMPAD_E2E_ADMIN_TOKEN")
    if not token:
        raise SystemExit("TEACHING_BLOCKS=1 requires POTAMPAD_E2E_ADMIN_TOKEN.")
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    source = "from __future__ import annotations\ndef solve(x: Missing): return teaching_value + 2\n"
    cases = [
        ("block-order", "teaching_value = 40", source, "print(solve(None))", "completed", "42\n", None),
        ("prelude-error", "\nraise ValueError('setup failed')", "print('main ran')", "print('postlude ran')", "error", "", ("prelude.py", 2)),
        ("main-error", "teaching_value = 40", "\n\nraise ValueError('solution failed')", "print('postlude ran')", "error", "", ("main.py", 3)),
        ("postlude-error", "teaching_value = 40", source, "\nraise ValueError('check failed')", "error", "", ("postlude.py", 2)),
        ("block-timeout", "teaching_value = 40", "while True: pass", "print('postlude ran')", "timed_out", "", None),
        ("block-stop", "teaching_value = 40", "while True: pass", "print('postlude ran')", "stopped", "", None),
        ("block-network", "teaching_value = 40", "try:\n import js\n js.fetch('https://example.invalid/blocked')\nexcept Exception:\n print('network-blocked')", "teaching_value += 2", "completed", "network-blocked\n", None),
    ]
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        admin = browser.new_context()
        login = admin.request.post(f"{base}/api/v1/admin/session", data={"token": token}, headers=headers)
        assert login.ok, login.status
        try:
            for name, prelude, source, postlude, status, stdout, location in cases:
                created = admin.request.post(
                    f"{base}/api/v1/manage/rooms",
                    data={"title": name, "language": "python", "runtime": "python-base", "content": source, "prelude": prelude, "postlude": postlude},
                    headers={**headers, "Idempotency-Key": str(uuid4())},
                )
                assert created.status == 201, created.status
                room = created.json()
                reviewer_context = browser.new_context()
                participant_context = browser.new_context()
                try:
                    link = admin.request.post(f"{base}/api/v1/manage/rooms/{room['id']}/reviewer-links", headers=headers)
                    assert link.ok, link.status
                    reviewer = reviewer_context.new_page()
                    participant = participant_context.new_page()
                    configure_transport(reviewer, mode)
                    configure_transport(participant, mode)
                    bootstraps = []
                    participant.on("response", lambda response: bootstraps.append(response.json()) if response.ok and response.url.endswith("/clients") else None)
                    reviewer_url = urljoin(base, link.json()["reviewer_url"])
                    assert urlsplit(reviewer_url)[:2] == urlsplit(base)[:2]
                    reviewer.goto(reviewer_url)
                    reviewer.get_by_role("button", name="Enter live room", exact=True).click()
                    reviewer.get_by_label("Display name").fill("Block reviewer")
                    reviewer.get_by_role("button", name="Join room", exact=True).click()
                    expect(reviewer.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
                    participant.goto(f"{base}/r/{room['alias']}")
                    participant.get_by_label("Display name").fill("Block student")
                    participant.get_by_role("button", name="Join room", exact=True).click()
                    expect(participant.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
                    expect(participant.get_by_label("Code editor").locator(".cm-line")).to_have_text([re.compile(r"^" + re.escape(line) + r"(?![\s\S])") for line in source.split("\n")])
                    participant.get_by_role("button", name="Run", exact=True).click()
                    if status == "stopped":
                        expect(reviewer.get_by_text("Running", exact=True)).to_be_visible(timeout=30000)
                        reviewer.get_by_role("button", name="Stop", exact=True).click()
                    label = {"completed": "Completed", "error": "Error", "timed_out": "Timed out", "stopped": "Stopped"}[status]
                    expect(reviewer.get_by_text(label, exact=True)).to_be_visible(timeout=30000)
                    archive = reviewer.request.get(f"{base}/api/v1/rooms/{room['alias']}/history/export")
                    assert archive.ok, archive.status
                    replayed = list(replay_runs(archive.json()).values())
                    assert len(replayed) == 1
                    assert replayed[0]["source"] == source
                    result = replayed[0]["result"]
                    assert result["status"] == status
                    assert result["stdout"] == stdout
                    if location:
                        assert f'File "{location[0]}", line {location[1]}' in result["stderr"]
                    assert "postlude ran" not in result["stdout"]
                    assert bootstraps
                    for public in [*bootstraps, archive.json()]:
                        assert "prelude" not in public and "postlude" not in public
                        assert json.dumps(prelude)[1:-1] not in json.dumps(public)
                        assert json.dumps(postlude)[1:-1] not in json.dumps(public)
                    expect(participant.get_by_label("Code editor").locator(".cm-line")).to_have_text([re.compile(r"^" + re.escape(line) + r"(?![\s\S])") for line in source.split("\n")])
                finally:
                    failure = sys.exception()
                    participant_context.close()
                    reviewer_context.close()
                    deleted = admin.request.delete(f"{base}/api/v1/admin/rooms/{room['id']}", headers=headers)
                    if deleted.status != 204 and failure is not None:
                        failure.add_note(f"Fixture deletion also failed with status {deleted.status}")
                    else:
                        assert deleted.status == 204, deleted.status
        finally:
            admin.close()
            browser.close()
    print(f"teaching blocks OK: {mode}", flush=True)


if __name__ == "__main__":
    test = test_python_teaching_blocks if os.environ.get("TEACHING_BLOCKS") == "1" else test_river_execution
    test(os.environ["BASE_URL"].rstrip("/"), os.environ.get("TRANSPORT", "ws"))
