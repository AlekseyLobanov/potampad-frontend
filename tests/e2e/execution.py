"""Live execution smoke check using two independent Chromium browsers."""
import json
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def configure(page, mode, observed):
    if mode != "ws":
        page.route_web_socket("**/api/v1/rooms/*/ws?*", lambda socket: socket.close())
    if mode == "http":
        page.route("**/api/v1/rooms/*/events?*", lambda route: route.abort())

    def websocket(socket):
        if mode == "ws":
            socket.on("framereceived", lambda frame: observed.add("ws") if "execution." in frame else None)

    def response(result):
        if result.ok and "/events?" in result.url:
            observed.add("sse")
        if result.ok and "/sync?" in result.url:
            observed.add("http")

    page.on("websocket", websocket)
    page.on("response", response)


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
        reviewer = reviewer_browser.new_page(viewport={"width": 1360, "height": 900}, color_scheme="dark")
        participant = participant_browser.new_page(viewport={"width": 390, "height": 780}, color_scheme="light")
        observed = set()
        reviewer_assets = []
        reviewer.on("request", lambda request: reviewer_assets.append(request.url) if "/runtime/" in request.url else None)
        configure(reviewer, mode, observed)
        configure(participant, mode, observed)

        response = reviewer.request.post(f"{base}/api/v1/rooms", data={"alias": alias}, headers=headers)
        assert response.status == 201, response.status
        for page in (reviewer, participant):
            page.goto(f"{base}/r/{alias}")
            expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
            expect(page.get_by_role("button", name="Run", exact=True)).to_have_count(0)
        reviewer.get_by_role("button", name="Room actions").click()
        reviewer.get_by_role("button", name="Code execution", exact=True).click()
        reviewer.get_by_role("checkbox", name="Enable code execution").check()
        run = participant.get_by_role("button", name="Run", exact=True)
        expect(run).to_be_enabled(timeout=15000)
        editor = participant.get_by_label("Code editor")
        source = "import js\nassert not any(hasattr(js, name) for name in ('fetch', 'parent', 'Worker'))\nprint('collaborative hello')"
        editor.fill(source)
        run.click()
        for page in (reviewer, participant):
            expect(page.get_by_label("Standard output")).to_have_text("collaborative hello", timeout=25000)
        expect(reviewer.get_by_role("button", name="Run", exact=True)).to_be_enabled()
        expect(participant.get_by_label("Output", exact=True)).to_be_visible()

        editor.fill("while True: pass")
        run.click()
        expect(reviewer.get_by_text("Running", exact=True)).to_be_visible(timeout=20000)
        late = participant_browser.new_page()
        configure(late, mode, observed)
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
        assert mode in observed, (mode, observed)

        if not reviewer.get_by_role("complementary", name="Room history").is_visible():
            reviewer.get_by_role("button", name="History", exact=True).click()
        reviewer.get_by_role("button", name="Refresh", exact=True).click()
        reviewer.get_by_role("checkbox", name="Runs only").check()
        cards = reviewer.get_by_role("button", name="Run ·", exact=False)
        expect(cards).to_have_count(2, timeout=10000)
        cards.first.click()
        expect(reviewer.get_by_label("Standard output")).to_have_text("collaborative hello")
        reviewer.get_by_role("button", name="Back to live", exact=True).first.click()
        expect(reviewer.get_by_text("Stopped", exact=True)).to_be_visible()
        reviewer.get_by_role("button", name="Room actions").click()
        reviewer.get_by_role("button", name="Code execution", exact=True).click()
        reviewer.get_by_role("checkbox", name="Enable code execution").uncheck()
        expect(participant.get_by_role("button", name="Run", exact=True)).to_have_count(0)
        expect(participant.get_by_label("Output", exact=True)).to_have_count(0)
        assert reviewer.request.post(endpoint + "/close", headers=headers).ok
        final_archive = reviewer.request.get(endpoint + "/history/export")
        assert final_archive.ok
        assert final_archive.json()["events"][-1]["type"] == "room.closed"
        expect(participant.get_by_text("This room has ended.", exact=False).first).to_be_visible(timeout=10000)
        participant_browser.close()
        reviewer_browser.close()
        print(f"execution OK: {mode}", flush=True)


if __name__ == "__main__":
    test_river_execution(os.environ["BASE_URL"].rstrip("/"), os.environ.get("TRANSPORT", "ws"))
