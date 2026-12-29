"""Chromium smoke test for a disposable PotamPad v1 instance."""

import json
import os
from pathlib import Path
from time import monotonic, sleep
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from execution import disable_room_websocket


def need(name):
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f"Set {name} to run the test against a disposable instance.")
    return value


def replay(archive):
    text = archive["initial_document"]["text"]
    revision = archive["initial_document"]["revision"]
    for event in archive["events"]:
        if event["type"] != "edit.accepted":
            continue
        for update in event["updates"]:
            revision += 1
            assert update["revision"] == revision
            encoded = text.encode("utf-16-le")
            for change in reversed(update["changes"]):
                start, end = 2 * change["from"], 2 * change["to"]
                encoded = encoded[:start] + change["insert"].encode("utf-16-le") + encoded[end:]
            text = encoded.decode("utf-16-le")
    assert revision == archive["final_document"]["revision"]
    assert text == archive["final_document"]["text"]
    return text


def wait_synced(page, text):
    expect(page.locator(".status [aria-live]")).to_have_text("Synced", timeout=15_000)
    expect(page.get_by_label("Code editor")).to_have_text(text, timeout=15_000)


def download_code(page, expected):
    page.get_by_role("button", name="Room actions").click()
    with page.expect_download() as downloaded:
        page.get_by_role("button", name="Download code", exact=True).click()
    assert Path(downloaded.value.path()).read_text(encoding="utf-8") == expected
    return downloaded.value.suggested_filename


def join_room(page):
    name = page.get_by_label("Display name")
    expect(name).to_have_value("")
    join = page.get_by_role("button", name="Join room", exact=True)
    name.fill("   ")
    expect(join).to_be_disabled()
    name.fill("Sam")
    join.click()


def run_review(browser, base, mode):
    reviewer = browser.new_context(viewport={"width": 1440, "height": 920}, accept_downloads=True)
    guest = browser.new_context(viewport={"width": 390, "height": 844})
    alias = "e2e-" + uuid4().hex[:12]
    path = f"{base}/r/{alias}"
    failures = []

    def tab(context):
        page = context.new_page()
        page.on("pageerror", lambda _error: failures.append("Unexpected browser error"))
        if mode == "sse":
            disable_room_websocket(page)
        return page

    owner = tab(reviewer)
    owner.emulate_media(color_scheme="dark")
    owner.goto(base)
    source = owner.get_by_role("link", name="PotamPad source on GitHub")
    expect(source).to_be_visible()
    expect(source).to_have_attribute("href", "https://github.com/AlekseyLobanov/potampad")
    expect(source).to_have_attribute("rel", "noopener noreferrer")
    assert owner.locator("html").get_attribute("lang") == "en"
    owner.keyboard.press("Tab")
    expect(owner.get_by_role("link", name="PotamPad home")).to_be_focused()
    theme = owner.get_by_role("button", name="Dark theme")
    expect(theme).to_have_attribute("aria-pressed", "true")
    theme.click()
    owner.reload()
    expect(theme).to_have_attribute("aria-pressed", "false")
    theme.click()
    owner.emulate_media(color_scheme="light")
    owner.reload()
    expect(theme).to_have_attribute("aria-pressed", "true")
    owner.get_by_label("Display name").fill("Alex")
    owner.get_by_label("Room alias", exact=True).fill(alias)
    owner.get_by_role("button", name="Create room").click()
    invite = owner.get_by_role("dialog", name="Room created")
    expect(invite.get_by_label("Participant link", exact=True)).to_have_value(path)
    assert urlsplit(invite.get_by_label("Reviewer link", exact=True).input_value()).fragment.startswith("reviewer=")
    owner.keyboard.press("Escape")
    expect(invite).not_to_be_visible()
    expect(owner).to_have_url(path)
    expect(source).to_be_visible()
    wait_synced(owner, "")

    first = tab(guest)
    history_requests = []
    first.on("request", lambda request: history_requests.append(request.url)
             if urlsplit(request.url).path.startswith(f"/api/v1/rooms/{alias}/history/") else None)
    sockets = []

    def open_ws(route):
        sockets.append(route)
        route.connect_to_server()

    if mode == "sse":
        with first.expect_response(lambda response: "/events?" in response.url and response.status == 200, timeout=15_000):
            first.goto(f"{base}/room/{alias}")
            join_room(first)
    else:
        first.route_web_socket("**/api/v1/rooms/*/ws?*", open_ws)
        first.goto(f"{base}/room/{alias}")
        join_room(first)
    wait_synced(first, "")
    assert first.evaluate("document.documentElement.scrollWidth") <= 390
    expect(first.get_by_text("Changes are recorded.", exact=False)).to_have_count(0)
    expect(first.get_by_role("complementary", name="Room history")).not_to_be_visible()
    for endpoint in ("export", "groups", "revisions/0", "analytics"):
        denied = guest.request.get(f"{base}/api/v1/rooms/{alias}/history/{endpoint}")
        assert denied.status == 403, f"Guest history {endpoint} returned {denied.status}"
        assert denied.json()["error"]["code"] == "reviewer_required"
    second = tab(guest)
    second.on("request", lambda request: history_requests.append(request.url)
              if urlsplit(request.url).path.startswith(f"/api/v1/rooms/{alias}/history/") else None)
    second.goto(path)
    wait_synced(second, "")

    owner.get_by_label("Code editor").press_sequentially("A")
    wait_synced(owner, "A")
    wait_synced(first, "A")
    wait_synced(second, "A")
    expect(owner.get_by_text("2 online", exact=True)).to_be_visible(timeout=15_000)

    if mode == "ws-fallback":
        with first.expect_response(lambda response: "/events?" in response.url and response.status == 200, timeout=15_000):
            assert sockets, "WebSocket connection was not observed"
            sockets[0].close()
    first.get_by_label("Code editor").press("End")
    first.get_by_label("Code editor").press_sequentially("B")
    wait_synced(first, "AB")
    wait_synced(owner, "AB")
    wait_synced(second, "AB")

    owner.get_by_label("Syntax language").select_option("javascript")
    expect(second.get_by_label("Syntax language")).to_have_value("javascript", timeout=15_000)
    panel = owner.get_by_role("complementary", name="Room history")
    panel.get_by_role("button", name="Refresh").click()
    group = panel.locator(".history-event").first
    expect(group).to_be_visible(timeout=15_000)
    group.click()
    history = owner.get_by_label("Historical code")
    expect(history).to_be_visible()
    historical_text = history.inner_text()
    first.get_by_label("Code editor").press("End")
    first.get_by_label("Code editor").press_sequentially("C")
    wait_synced(first, "ABC")
    expect(history).to_have_text(historical_text)
    assert download_code(owner, historical_text).startswith(f"{alias}-r")
    panel.get_by_role("button", name="Diff", exact=True).click()
    diff = panel.get_by_role("region", name="Revision diff")
    diff.get_by_label("From").fill("0")
    diff.get_by_label("To").fill("2")
    diff.get_by_role("button", name="Compare").click()
    expect(diff.locator("pre .insert")).to_have_text("AB")
    diff.get_by_label("To").fill("3")
    diff.get_by_role("button", name="Compare").click()
    expect(diff.get_by_text("This revision is outside the current history.", exact=False)).to_be_visible()
    with owner.expect_response(lambda response: "/history/analytics?" in response.url and response.ok):
        panel.get_by_role("button", name="Refresh", exact=True).click()
    expect(panel.get_by_role("button", name="Refresh", exact=True)).to_be_enabled()
    diff.get_by_label("From").fill("0")
    diff.get_by_label("To").fill("3")
    diff.get_by_role("button", name="Compare").click()
    expect(diff.locator("pre .insert")).to_have_text("ABC")
    owner.get_by_role("button", name="Back to live").click()
    wait_synced(owner, "ABC")
    assert download_code(owner, "ABC") == f"{alias}.js"

    with owner.expect_download() as downloaded:
        panel.get_by_role("button", name="Export JSON").click()
    archived = json.loads(Path(downloaded.value.path()).read_text(encoding="utf-8"))
    assert archived["format"] == "potampad-history"
    assert archived["position_encoding"] == "utf-16"
    assert replay(archived) == "ABC"
    assert archived["final_document"]["language"] == "javascript"

    owner.get_by_role("button", name="Room actions").click()
    owner.get_by_role("button", name="End room", exact=True).click()
    owner.get_by_role("dialog", name="End room?").get_by_role("button", name="End room").click()
    expect(first.get_by_role("heading", name="This room has ended.")).to_be_visible(timeout=15_000)
    expect(owner.get_by_label("Historical code")).to_have_text("ABC", timeout=15_000)
    assert download_code(owner, "ABC") == f"{alias}-r3.js"
    assert not history_requests, "Guest pages fetched history"
    assert not failures, failures
    settings = reviewer.request.get(f"{base}/api/v1/rooms/{alias}/settings")
    assert settings.ok
    history_policy = settings.json()["history"]
    reviewer.close()
    guest.close()
    return alias, history_policy


def run_regressions(browser, base, mode):
    reviewer = browser.new_context(accept_downloads=True)
    participant = browser.new_context(accept_downloads=True)
    owner = reviewer.new_page()
    guest = participant.new_page()
    if mode == "sse":
        for page in (owner, guest):
            disable_room_websocket(page)
    alias = "e2e-regression-" + uuid4().hex[:8]
    path = f"{base}/r/{alias}"
    endpoint = f"{base}/api/v1/rooms/{alias}"
    owner.goto(base)
    owner.get_by_label("Display name").fill("Alex")
    owner.get_by_label("Room alias", exact=True).fill(alias)
    owner.get_by_role("button", name="Create room").click()
    invite = owner.get_by_role("dialog", name="Room created")
    fragment = urlsplit(invite.get_by_label("Reviewer link", exact=True).input_value()).fragment
    invite.get_by_role("button", name="Done").click()
    guest.goto(path)
    join_room(guest)
    wait_synced(guest, "")
    wait_synced(owner, "")
    participant.set_offline(True)
    guest.get_by_label("Code editor").press_sequentially("local draft")
    expect(guest.locator(".status [aria-live]")).to_contain_text("pending")

    settings = reviewer.request.get(f"{endpoint}/settings")
    assert settings.ok
    limit = settings.json()["limits"]["max_document_bytes"]
    reviewer.set_offline(True)
    editor = owner.get_by_label("Code editor")
    editor.press_sequentially("A")
    expect(owner.locator(".status [aria-live]")).to_contain_text("pending")
    owner.once("dialog", lambda dialog: dialog.dismiss())
    owner.get_by_role("link", name="PotamPad home").click()
    expect(owner).to_have_url(path)
    owner.once("dialog", lambda dialog: dialog.dismiss())
    with owner.expect_event("dialog"):
        owner.evaluate("history.back()")
    expect(owner).to_have_url(path)
    expect(editor).to_have_text("A")
    editor.focus()
    owner.keyboard.insert_text("x" * (limit + 1))
    expect(owner.get_by_text("This edit exceeds the room’s document size limit.")).to_be_visible()
    owner.keyboard.insert_text("y" * (limit + 1))
    expect(owner.get_by_role("button", name="Copy local draft")).to_have_count(2)
    expect(editor).to_have_text("A")
    expect(editor).to_have_attribute("contenteditable", "true")
    drafts = owner.get_by_role("button", name="Dismiss draft")
    drafts.first.click()
    expect(drafts).to_have_count(1)
    drafts.click()
    editor.press("ArrowLeft")
    editor.press("ArrowRight")
    editor.press_sequentially("B")
    editor.press("ArrowLeft")
    editor.press("ArrowRight")
    editor.press_sequentially("C")
    reviewer.set_offline(False)
    wait_synced(owner, "ABC")
    groups = reviewer.request.get(f"{endpoint}/history/groups").json()["groups"]
    assert [(group["last_revision"], group["end_reason"]) for group in groups[:2]] == [
        (1, "cursor_move"), (2, "cursor_move")
    ]

    owner.get_by_role("button", name="Room actions").click()
    owner.get_by_role("button", name="End room", exact=True).click()
    owner.get_by_role("dialog", name="End room?").get_by_role("button", name="End room").click()
    expect(owner.get_by_label("Historical code")).to_have_text("ABC")
    participant.set_offline(False)
    expect(guest.get_by_role("heading", name="This room has ended.")).to_be_visible(timeout=15_000)
    guest.evaluate("(fragment) => { location.hash = fragment; }", fragment)
    expect(guest.get_by_role("complementary", name="Room history")).to_be_visible()
    expect(guest.get_by_text("A local draft still contains unconfirmed edits.")).to_be_visible()
    assert download_code(guest, "ABC") == f"{alias}-r3.py"

    owner.get_by_role("button", name="Refresh", exact=True).click()
    owner.get_by_label("Playback speed").select_option("4")
    owner.evaluate("""() => {
        window.playbackFrames = [];
        new MutationObserver(() => {
            const text = document.querySelector('[aria-label="Historical code"]')?.textContent;
            if (text && text !== window.playbackFrames.at(-1)) window.playbackFrames.push(text);
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
    }""")

    def delay_revision(route):
        response = route.fetch()
        sleep(0.5)
        route.fulfill(response=response)

    owner.route("**/history/revisions/*", delay_revision)
    owner.get_by_role("button", name="Play", exact=True).click()
    owner.wait_for_function("window.playbackFrames.slice(-3).join('|') === 'A|AB|ABC'")
    expect(owner.get_by_role("button", name="Play", exact=True)).to_be_visible()
    reviewer.close()
    participant.close()
    return alias


def run_admin(browser, base, alias, history_policy, regression_alias, token):
    admin = browser.new_context()
    page = admin.new_page()
    errors = []
    page.on("pageerror", lambda _error: errors.append("Unexpected administration browser error"))
    root = f"{base}/api/v1/admin"
    denied = admin.request.get(f"{root}/settings")
    assert denied.status == 401
    assert denied.json()["error"]["code"] == "admin_session_required"
    page.goto(f"{base}/admin")
    page.get_by_label("Administration token").fill(token)
    page.get_by_role("button", name="Sign in").click()
    expect(page.get_by_role("button", name="Sign out")).to_be_visible()
    address = urlsplit(base)
    headers = {"Origin": f"{address.scheme}://{address.netloc}", "X-PotamPad-CSRF": "1"}
    settings_endpoint = f"{root}/settings"
    setting = "creation.public_creation_enabled"
    pause = "room_defaults.history.group_pause"
    age = "room_defaults.history.group_max_age"
    ttl = "room_defaults.ttl"
    original = admin.request.get(settings_endpoint).json()
    overrides = {setting: False, pause: original["values"][pause] + 100,
                 age: original["values"][age] + 200, ttl: 5000}
    expiring_alias = f"{alias}-ttl"

    def patch_settings(values):
        current = admin.request.get(settings_endpoint).json()
        response = admin.request.patch(settings_endpoint, headers=headers,
                                       data={"expected_version": current["version"], "overrides": values})
        assert response.ok, f"Settings update returned {response.status}"

    def find_room(want):
        response = admin.request.get(f"{root}/rooms", params={"alias": want})
        assert response.ok
        return next((room for room in response.json()["rooms"] if room["alias"] == want), None)

    page.get_by_role("button", name="Settings", exact=True).click()
    page.get_by_role("navigation", name="Settings sections").get_by_role("button", name="Creation and access", exact=True).click()
    public = page.get_by_label("Public room creation")
    expect(public).to_be_checked()
    try:
        public.uncheck()
        page.get_by_role("button", name="Save changes (1)").click()
        expect(page.get_by_text("Changes saved", exact=True)).to_be_visible()
        visitor = browser.new_page()
        visitor.goto(base)
        expect(visitor.get_by_role("button", name="Create room")).to_be_disabled()
        expect(visitor.get_by_role("button", name="Join room")).to_be_enabled()
        visitor.close()
        patch_settings(overrides)
        created = admin.request.post(f"{root}/rooms", headers=headers, data={"alias": expiring_alias, "display_name": "Alex"})
        assert created.status == 201
        expiring_endpoint = f"{base}/api/v1/rooms/{expiring_alias}"
        settings = admin.request.get(f"{expiring_endpoint}/settings")
        assert settings.ok
        assert settings.json()["history"]["group_pause_ms"] == overrides[pause]
        assert settings.json()["history"]["group_max_age_ms"] == overrides[age]
        assert find_room(expiring_alias) is not None
        expiring_id = created.json()["room"]["id"]
        grant = admin.request.post(f"{root}/rooms/{expiring_id}/review", headers=headers)
        assert grant.status == 201
        denied = admin.request.patch(f"{expiring_endpoint}/document", headers=headers,
                                     data={"language": "go", "expected_event_seq": 1})
        assert denied.status == 403, f"Delegated edit returned {denied.status}"
        page.get_by_role("navigation", name="Administration", exact=True).get_by_role("button", name="Rooms", exact=True).click()
        page.get_by_label("Search by alias").fill(alias)
        page.get_by_role("button", name="Search", exact=True).click()
        row = page.get_by_role("row").filter(has=page.get_by_role("rowheader", name=alias, exact=True))
        row.get_by_role("button", name="Review only", exact=True).click()
        expect(page).to_have_url(f"{base}/r/{alias}")
        editor = page.get_by_label("Code editor")
        expect(editor).to_have_text("ABC")
        expect(editor).to_have_attribute("contenteditable", "false")
        endpoint = f"{base}/api/v1/rooms/{alias}"
        session = admin.request.get(f"{endpoint}/session")
        assert session.ok
        assert session.json()["role"] == "delegated_reviewer"
        settings = admin.request.get(f"{endpoint}/settings")
        assert settings.ok and settings.json()["history"] == history_policy
    finally:
        patch_settings({key: original["values"][key] if original["sources"][key] == "admin" else None
                        for key in overrides})
    deadline = monotonic() + 75
    while find_room(expiring_alias):
        assert monotonic() < deadline, "Short-TTL room survived the retention sweep"
        sleep(1)
    assert find_room(alias) is not None
    page.goto(f"{base}/admin")
    page.get_by_role("navigation", name="Administration", exact=True).get_by_role("button", name="Rooms", exact=True).click()
    page.get_by_label("Search by alias").fill(alias)
    page.get_by_role("button", name="Search", exact=True).click()
    row = page.get_by_role("row").filter(has=page.get_by_role("rowheader", name=alias, exact=True))
    expect(row).to_be_visible()
    row.get_by_role("button", name="Delete", exact=True).click()
    dialog = page.get_by_role("dialog", name="Delete room?")
    dialog.get_by_label(f"Type {alias} to confirm").fill(alias)
    dialog.get_by_role("button", name="Delete room").click()
    expect(row).not_to_be_visible()
    regression_room = find_room(regression_alias)
    assert regression_room is not None
    deleted = admin.request.delete(f"{root}/rooms/{regression_room['id']}", headers=headers)
    assert deleted.status == 204
    page.get_by_role("button", name="Sign out").click()
    expect(page.get_by_role("button", name="Sign in")).to_be_visible()
    assert not errors, errors
    admin.close()


def main():
    base = need("BASE_URL").rstrip("/")
    mode = os.environ.get("POTAMPAD_E2E_TRANSPORT", "ws-fallback")
    if mode not in {"ws-fallback", "sse"}:
        raise SystemExit("POTAMPAD_E2E_TRANSPORT must be ws-fallback or sse.")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        alias, history_policy = run_review(browser, base, mode)
        regression_alias = run_regressions(browser, base, mode)
        token = os.environ.get("POTAMPAD_E2E_ADMIN_TOKEN")
        if token:
            run_admin(browser, base, alias, history_policy, regression_alias, token)
        else:
            print("Administration and cleanup skipped. POTAMPAD_E2E_ADMIN_TOKEN was unset.")
        browser.close()
    print("River browser workflow passed.")


if __name__ == "__main__":
    main()
