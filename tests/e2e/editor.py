"""Verify that the shown room alias and live editor shortcuts work in a browser."""

from playwright.sync_api import expect, sync_playwright

from river import need, wait_synced


def create_suggested_room(page, base):
    with page.expect_response(lambda response: response.url == f"{base}/api/v1/capabilities") as capabilities:
        page.goto(base)
    rules = capabilities.value.json()
    alias = rules["suggested_room_alias"]
    assert len(alias.split("-")) == rules["alias"]["word_count"]
    field = page.get_by_label("Room alias", exact=True)
    expect(field).to_have_value(alias)
    page.get_by_label("Display name", exact=True).fill("Alex")
    create = page.get_by_role("button", name="Create room", exact=True)
    expect(create).to_be_enabled()
    with page.expect_response(lambda response: response.url == f"{base}/api/v1/rooms") as created:
        create.click()
    assert created.value.status == 201
    assert created.value.request.post_data_json["alias"] == alias
    assert created.value.json()["room"]["alias"] == alias
    page.get_by_role("dialog", name="Room created").get_by_role("button", name="Done").click()
    expect(page).to_have_url(f"{base}/r/{alias}")
    wait_synced(page, "")


def check_editor_keys(page):
    page.get_by_role("button", name="Editor", exact=True).click()
    settings = page.get_by_role("dialog", name="Editor settings")
    settings.get_by_label("Tab size").select_option("2")
    settings.get_by_role("button", name="Save", exact=True).click()

    editor = page.get_by_label("Code editor")
    lines = editor.locator(".cm-line")
    editor.fill("first\nsecond")
    expect(lines).to_have_count(2)
    editor.press("Control+a")
    page.keyboard.press("Tab")
    expect(lines.nth(0)).to_have_js_property("textContent", "  first")
    expect(lines.nth(1)).to_have_js_property("textContent", "  second")
    expect(editor).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(lines.nth(0)).to_have_js_property("textContent", "first")
    expect(lines.nth(1)).to_have_js_property("textContent", "second")

    editor.press("ControlOrMeta+a")
    page.keyboard.insert_text("replacement")
    expect(lines).to_have_count(1)
    expect(lines.first).to_have_js_property("textContent", "replacement")
    page.keyboard.press("Tab")
    expect(lines.first).to_have_js_property("textContent", "  replacement")
    page.keyboard.press("Shift+Tab")
    expect(lines.first).to_have_js_property("textContent", "replacement")
    page.keyboard.press("Escape")
    page.keyboard.press("Tab")
    expect(page.get_by_label("Syntax language")).to_be_focused()
    wait_synced(page, "replacement")


if __name__ == "__main__":
    base = need("BASE_URL").rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        create_suggested_room(page, base)
        check_editor_keys(page)
        browser.close()
    print("Room alias and editor shortcuts passed.")
