"""Check simultaneous editing capacity across the supported transports."""
import argparse
import json
import os
from time import monotonic

from playwright.sync_api import expect, sync_playwright

from execution import configure
from polling import create_room, join, roster


def watch(page, mode, trace):
    configure(page, mode, set())

    def websocket(socket):
        trace.append("ws")
        socket.on("framereceived", record_frame)

    def record_frame(frame):
        message = json.loads(frame)
        if message.get("error", {}).get("code") == "room_full":
            trace.append("ws:full")
        if message.get("type") == "edit.receipt":
            trace.append("ws:receipt")

    def response(reply):
        for endpoint, label in (("/events?", "sse"), ("/presence/polling", "http")):
            if endpoint in reply.url:
                trace.append(f"{label}:{reply.status}")

    def failed(request):
        if "/events?" in request.url:
            trace.append("sse:failed")

    page.on("websocket", websocket)
    page.on("response", response)
    page.on("requestfailed", failed)


def snapshot(page, endpoint):
    doc = page.request.get(endpoint + "/document")
    journal = page.request.get(endpoint + "/history/export")
    assert doc.ok and journal.ok
    return doc.json(), journal.json()["events"]


def assert_rejection_path(mode, trace, baseline=False):
    if mode == "ws":
        assert "ws:full" in trace, trace
        if not baseline:
            assert not any(event.startswith(("sse:", "http:")) for event in trace), trace
            return
    if mode != "http":
        assert "sse:429" in trace, trace
        assert trace.index("sse:429") < trace.index("http:429"), trace
    else:
        assert trace.index("sse:failed") < trace.index("http:429"), trace


def assert_delivery(mode, trace):
    if mode == "ws":
        assert "ws:receipt" in trace and "sse:200" not in trace and "http:200" not in trace, trace
    if mode == "sse":
        assert "sse:200" in trace and "http:200" not in trace, trace
    if mode == "http":
        assert "sse:200" not in trace and "http:200" in trace, trace


def check_capacity(browser, base, mode, limit, baseline):
    with browser.new_context() as alex_context, browser.new_context() as sam_context:
        alex = alex_context.new_page()
        sam = sam_context.new_page()
        alias = create_room(alex, base)
        endpoint = f"{base}/api/v1/rooms/{alias}"
        settings = alex.request.get(endpoint + "/settings").json()
        actual_limit = settings["limits"]["max_participants"]
        assert actual_limit == limit, f"stand capacity is {actual_limit}, expected {limit}"

        alex.goto(f"{base}/r/{alias}")
        expect(alex.get_by_text("1 online", exact=True)).to_be_visible()
        tab = alex_context.new_page()
        tab.goto(f"{base}/r/{alias}")
        expect(tab.get_by_text("Synced", exact=True)).to_be_visible()
        roster(alex, endpoint, ["Alex", "Alex"], 1)
        if not baseline:
            alex.get_by_role("button", name="Room actions").click()
            execution = alex.get_by_role("switch", name="Code execution")
            execution.press("Space")
            expect(execution).to_be_checked()
            execution.press("Escape")
        before = snapshot(alex, endpoint)
        trace = []
        watch(sam, mode, trace)
        join(sam, base, alias)
        editor = sam.get_by_label("Code editor")

        if baseline:
            if "http:429" not in trace:
                sam.wait_for_event("response", lambda reply: (
                    reply.url.endswith("/presence/polling") and reply.status == 429
                ))
            expect(sam.get_by_text("Synced", exact=True)).to_be_visible()
            roster(alex, endpoint, ["Alex", "Alex"], 1)
            editor.fill("Sam edited the document")
            expect(alex.get_by_label("Code editor")).to_have_text("Sam edited the document")
            after = snapshot(alex, endpoint)
            assert after[0]["revision"] == before[0]["revision"] + 1
            assert len(after[1]) == len(before[1]) + 1
            roster(alex, endpoint, ["Alex", "Alex"], 1)
            assert_rejection_path(mode, trace, baseline=True)
            print(f"{mode}: refusal followed by Synced and committed edit at 1 online", flush=True)
            return

        if limit == 1:
            expect(sam.get_by_text("Room is full", exact=True)).to_be_visible()
            assert_rejection_path(mode, trace)
            expect(editor).not_to_be_editable()
            expect(sam.get_by_role("button", name="Run", exact=True)).to_be_disabled()
            roster(alex, endpoint, ["Alex", "Alex"], 1)
            tab.close()
            editor.press("End")
            editor.press("X")
            assert snapshot(alex, endpoint) == before
            alex.reload()
            expect(alex.get_by_text("1 online", exact=True)).to_be_visible()
            assert snapshot(alex, endpoint) == before
            alex.close()
            sam.get_by_role("button", name="Retry connection").click()
        expect(sam.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
        editor.fill("Sam edited the document")
        expect(sam.get_by_text("Synced", exact=True)).to_be_visible()
        if limit == 2:
            expect(alex.get_by_label("Code editor")).to_have_text("Sam edited the document")
            roster(alex, endpoint, ["Alex", "Alex", "Sam"], 2)
        assert_delivery(mode, trace)
        after = snapshot(alex_context, endpoint)
        assert after[0]["text"] == "Sam edited the document"
        assert after[0]["revision"] == before[0]["revision"] + 1
        assert [event["type"] for event in after[1][len(before[1]):]] == ["edit.accepted"]
        print(f"{mode}: capacity {limit} OK", flush=True)


def check_pending_after_expiry(browser, base):
    with browser.new_context() as alex_context, browser.new_context() as sam_context:
        alex = alex_context.new_page()
        sam = sam_context.new_page()
        alias = create_room(alex, base)
        endpoint = f"{base}/api/v1/rooms/{alias}"
        policy = alex.request.get(endpoint + "/settings").json()["presence"]
        sockets = []

        def open_ws(route):
            sockets.append(route)
            route.connect_to_server()

        alex.route_web_socket("**/api/v1/rooms/*/ws?*", open_ws)
        alex.add_init_script("""window.EventSource = class extends window.EventSource {
            constructor(...args) {
                super(...args);
                window.capacitySource = this;
            }
        };""")
        alex.goto(f"{base}/r/{alias}")
        expect(alex.get_by_text("Synced", exact=True)).to_be_visible()
        with alex.expect_response(lambda reply: "/events?" in reply.url and reply.ok):
            sockets[0].close()
        expect(alex.get_by_text("Synced", exact=True)).to_be_visible()
        alex.route("**/api/v1/rooms/*/events?*", lambda route: route.abort())
        with alex.expect_response(lambda reply: reply.url.endswith("/presence/polling") and reply.ok):
            alex.evaluate("window.capacitySource.onerror(new Event('error'))")
        expect(alex.get_by_text("Synced", exact=True)).to_be_visible()
        expect(alex.get_by_text("1 online", exact=True)).to_be_visible()

        editor = alex.get_by_label("Code editor")
        alex.route("**/updates", lambda route: route.abort())
        with alex.expect_request(lambda request: request.url.endswith("/updates")):
            editor.fill("Alex pending")
        alex.evaluate("window.dispatchEvent(new Event('offline'))")
        expect(alex.get_by_text("Offline · pending", exact=True)).to_be_visible()
        alex.unroute("**/updates")
        expires = monotonic() + policy["ttl_ms"] / 1000 + 6
        while alex.request.get(endpoint + "/presence").json()["participant_count"]:
            assert monotonic() < expires, "offline polling client did not expire"
            alex.wait_for_timeout(500)

        join(sam, base, alias)
        expect(sam.get_by_text("Synced", exact=True)).to_be_visible()
        sam.get_by_label("Code editor").fill("Sam committed")
        expect(sam.get_by_text("Synced", exact=True)).to_be_visible()
        before = snapshot(alex, endpoint)
        assert before[0]["text"] == "Sam committed" and before[0]["revision"] == 1

        receipts = []
        alex.on("response", lambda reply: receipts.append(reply.status)
                if "/batches/" in reply.url else None)
        alex.evaluate("window.dispatchEvent(new Event('online'))")
        expect(alex.get_by_text("Room is full", exact=True)).to_be_visible()
        expect(editor).not_to_be_editable()
        assert 404 in receipts
        assert snapshot(alex, endpoint) == before
        assert alex.evaluate("""() => {
            const event = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(event);
            return event.defaultPrevented;
        }""")
        room_actions = alex.get_by_role("button", name="Room actions")
        room_actions.click()
        expect(alex.get_by_role("button", name="Copy local code")).to_be_visible()
        room_actions.press("Escape")
        for text in ("Alex pending", "Sam committed"):
            expect(editor).to_contain_text(text)

        sam.close()
        alex.get_by_role("button", name="Retry connection").click()
        expect(alex.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
        after = snapshot(alex, endpoint)
        assert after[0]["revision"] == 2
        assert after[0]["text"].count("Alex pending") == 1
        assert after[0]["text"].count("Sam committed") == 1
        assert [event["type"] for event in after[1][len(before[1]):]] == ["edit.accepted"]
        print("WS → SSE → HTTP, polling expiry, receipt lookup and rebased pending OK", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=1, choices=(1, 2))
    parser.add_argument("--baseline", action="store_true")
    args = parser.parse_args()
    if args.baseline and args.limit != 1:
        parser.error("--baseline requires a stand with --limit 1")
    base = os.environ["BASE_URL"].rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for mode in ("ws", "sse", "http"):
            check_capacity(browser, base, mode, args.limit, args.baseline)
        if args.limit == 1 and not args.baseline:
            check_pending_after_expiry(browser, base)
        browser.close()
