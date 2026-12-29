"""Chromium CDP composition and clipboard regression on disposable rooms."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from execution import configure_transport
from river import replay


def wait_synced(page, text):
    expect(page.locator(".status [aria-live]")).to_have_text("Synced", timeout=15000)
    expect(page.get_by_label("Code editor").locator(".cm-line")).to_have_text(text.split("\n"), timeout=15000)


def run(browser, base):
    with browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as owner_context, browser.new_context(permissions=["clipboard-read", "clipboard-write"]) as guest_context:
        owner, guest = owner_context.new_page(), guest_context.new_page()
        configure_transport(owner, "http")
        alias = "advanced-editor-" + uuid4().hex[:12]
        endpoint = base + "/api/v1/rooms/" + alias
        headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
        reply = owner.request.post(base + "/api/v1/rooms", data={"alias": alias, "display_name": "Owner"}, headers=headers)
        assert reply.status == 201
        owner.goto(base + "/r/" + alias)
        guest.goto(owner.url)
        guest.get_by_label("Display name").fill("Guest")
        guest.get_by_role("button", name="Join room", exact=True).click()
        for page in (owner, guest):
            wait_synced(page, "")
        editor = owner.get_by_label("Code editor")
        peer = guest.get_by_label("Code editor")
        editor.fill("prefix\nsuffix")
        wait_synced(guest, "prefix\nsuffix")
        wait_synced(owner, "prefix\nsuffix")
        editor.press("Control+End")
        owner.evaluate("""() => {
          window.compositionActive = false;
          document.addEventListener('compositionstart', () => window.compositionActive = true, true);
          document.addEventListener('compositionend', () => window.compositionActive = false, true);
        }""")
        cdp = owner_context.new_cdp_session(owner)
        cdp.send("Input.imeSetComposition", {"text": "漢", "selectionStart": 1, "selectionEnd": 1})
        assert owner.evaluate("window.compositionActive"), "Chromium composition did not start"
        peer.press("Control+Home")
        peer.press("x")
        expect(peer.locator(".cm-line").first).to_have_text("xprefix")
        expect(guest.locator(".status [aria-live]")).to_have_text("Synced", timeout=15000)
        remote = guest.request.get(endpoint + "/document")
        assert remote.ok and remote.json()["text"].startswith("xprefix"), "Peer edit was not accepted during composition"
        assert owner.evaluate("window.compositionActive"), "Composition ended before the peer edit was accepted"
        cdp.send("Input.insertText", {"text": "漢"})
        expected = "xprefix\nsuffix漢"
        for page in (owner, guest):
            wait_synced(page, expected)
        # Separate the composition from the next undo group (CodeMirror's
        # default history grouping interval is 500 ms).
        owner.wait_for_timeout(600)
        held = []
        owner.route("**/updates", lambda route: held.append(route))
        editor.press("End")
        editor.press("z")
        expect(editor.locator(".cm-line").last).to_have_text("suffix漢z")
        for _ in range(100):
            if held:
                break
            owner.wait_for_timeout(20)
        assert held, "Pending edit request was not intercepted"
        editor.press("Control+z")
        expect(editor.locator(".cm-line").last).to_have_text("suffix漢")
        editor.press("Control+y")
        expect(editor.locator(".cm-line").last).to_have_text("suffix漢z")
        owner.unroute("**/updates")
        for route in held:
            route.continue_()
        expected += "z"
        for page in (owner, guest):
            wait_synced(page, expected)
        settings = owner.request.get(endpoint + "/settings").json()
        limit = settings["limits"]["max_document_bytes"]
        line = "😀" * 100 + "\n"
        available = limit - len(expected.encode()) - 8
        paste = line * (available // len(line.encode())) + "x" * (available % len(line.encode()))
        owner.evaluate("text => navigator.clipboard.writeText(text)", paste)
        editor.press("Control+End")
        editor.press("Control+v")
        expect(owner.locator(".status [aria-live]")).to_have_text("Synced", timeout=20000)
        doc = owner.request.get(endpoint + "/document").json()
        assert doc["text"] == expected + paste, "Unicode paste was lost or truncated"
        expect(guest.locator(".status [aria-live]")).to_have_text("Synced", timeout=20000)
        assert guest.request.get(endpoint + "/document").json() == doc
        for page in (owner, guest):
            local = page.get_by_label("Code editor")
            local.press("Control+a")
            local.press("Control+c")
            assert page.evaluate("navigator.clipboard.readText()") == doc["text"], "Local editor differs from canonical document"
            local.press("Control+End")
        owner.evaluate("text => navigator.clipboard.writeText(text)", "y" * 32)
        editor.press("Control+v")
        expect(owner.get_by_text("This edit exceeds the room’s document size limit.", exact=True)).to_be_visible(timeout=5000)
        assert owner.request.get(endpoint + "/document").json() == doc, "Oversize paste mutated document"
        archive = owner.request.get(endpoint + "/history/export").json()
        assert replay(archive) == doc["text"]
        kinds = {update.get("input_kind") for event in archive["events"] if event["type"] == "edit.accepted" for update in event["updates"]}
        assert {"ime", "paste", "undo", "redo"} <= kinds, f"Input classifications missing: {kinds}"
        print("CDP composition, delayed edit undo/redo and Unicode paste: OK", flush=True)


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        run(browser, os.environ["BASE_URL"].rstrip("/"))
        browser.close()
