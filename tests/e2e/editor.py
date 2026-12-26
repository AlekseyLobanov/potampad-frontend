"""Verify that the shown room alias and live editor shortcuts work in a browser."""

import base64
from uuid import uuid4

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


def create_room_without_suggestion(page, base):
    def omit_suggestion(route):
        response = route.fetch()
        capabilities = response.json()
        capabilities.pop("suggested_room_alias", None)
        route.fulfill(response=response, json=capabilities)

    page.route("**/api/v1/capabilities", omit_suggestion)
    page.goto(base)
    expect(page.get_by_label("Room alias", exact=True)).to_have_value("")
    page.get_by_label("Display name", exact=True).fill("Alex")
    with page.expect_response(lambda response: response.url == f"{base}/api/v1/rooms") as created:
        page.get_by_role("button", name="Create room", exact=True).click()
    assert created.value.status == 201
    assert "alias" not in created.value.request.post_data_json
    alias = created.value.json()["room"]["alias"]
    page.get_by_role("dialog", name="Room created").get_by_role("button", name="Done").click()
    expect(page).to_have_url(f"{base}/r/{alias}")


def recover_from_taken_suggestion(page, base):
    with page.expect_response(lambda response: response.url == f"{base}/api/v1/capabilities") as capabilities:
        page.goto(base)
    suggested = capabilities.value.json()["suggested_room_alias"]
    field = page.get_by_label("Room alias", exact=True)
    expect(field).to_have_value(suggested)
    occupied = page.request.post(
        f"{base}/api/v1/rooms",
        headers={"Origin": base, "X-PotamPad-CSRF": "1"},
        data={"alias": suggested, "display_name": "Other creator"},
    )
    assert occupied.status == 201
    page.get_by_label("Display name", exact=True).fill("Alex")
    create = page.get_by_role("button", name="Create room", exact=True)
    create.click()
    expect(page.get_by_role("alert")).to_have_text("This room alias is already in use. Choose another alias.")
    expect(field).to_have_value(suggested)
    alias = "e2e-alias-" + uuid4().hex[:8]
    field.fill(alias)
    create.click()
    page.get_by_role("dialog", name="Room created").get_by_role("button", name="Done").click()
    expect(page).to_have_url(f"{base}/r/{alias}")


def check_editor_keys(page):
    page.get_by_role("button", name="Editor", exact=True).click()
    settings = page.get_by_role("dialog", name="Editor settings")
    settings.get_by_label("Tab size").select_option("2")
    settings.get_by_role("button", name="Save", exact=True).click()

    editor = page.get_by_label("Code editor")
    expect(editor).to_have_accessible_description(
        "Tab indents. Shift plus Tab removes an indent. Press Escape, then Tab to move focus out of the editor."
    )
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
    expect(page.get_by_role("link", name="PotamPad source on GitHub (opens in a new tab)")).to_be_focused()
    page.keyboard.press("Tab")
    expect(page.get_by_label("Syntax language")).to_be_focused()

    editor.focus()
    page.keyboard.press("Tab")
    expect(editor).to_be_focused()
    expect(lines.first).to_have_js_property("textContent", "  replacement")
    page.keyboard.press("Escape")
    page.keyboard.press("Shift+Tab")
    expect(editor).not_to_be_focused()

    editor.focus()
    page.keyboard.press("Shift+Tab")
    expect(editor).to_be_focused()
    expect(lines.first).to_have_js_property("textContent", "replacement")
    wait_synced(page, "replacement")


def check_selection_rendering(page):
    """Check painted selections and caret geometry in both selection directions."""
    # Live history can mount a timeline as edits arrive and move the editor
    # between coordinate sampling and the screenshot. Keep this check stationary.
    history = page.get_by_role("complementary", name="Room history")
    history_was_open = history.is_visible()
    if history_was_open:
        history.get_by_role("button", name="Hide history", exact=True).click()
        expect(history).not_to_be_visible()
    page.get_by_role("button", name="Editor", exact=True).click()
    settings = page.get_by_role("dialog", name="Editor settings")
    settings.get_by_label("Tab size").select_option("2")
    settings.get_by_role("button", name="Save", exact=True).click()
    editor = page.get_by_label("Code editor")
    theme = page.get_by_role("button", name="Dark theme", exact=True)
    original_theme = theme.get_attribute("aria-pressed")

    def pixels(points):
        screenshot = base64.b64encode(page.screenshot(scale="css")).decode("ascii")
        return page.evaluate("""async ({screenshot, points}) => {
            const image = new Image();
            image.src = 'data:image/png;base64,' + screenshot;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            return points.map(({x, y}) =>
                Array.from(context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data));
        }""", {"screenshot": screenshot, "points": points})

    try:
        for dark in ("false", "true"):
            if theme.get_attribute("aria-pressed") != dark:
                theme.click()
            expect(theme).to_have_attribute("aria-pressed", dark)
            for backward in (False, True):
                # Trailing spaces provide selected pixels without glyphs on the
                # final line, so the test measures the painted background alone.
                text = ["e2e2e2  ", "dasd  ", "das  "]
                editor.fill("\n".join(text))
                if backward:
                    editor.press("ControlOrMeta+End")
                    editor.press("ControlOrMeta+Shift+Home")
                    editor.press("Shift+ArrowRight")
                    editor.press("Shift+ArrowRight")
                else:
                    editor.press("ControlOrMeta+Home")
                    editor.press("ArrowRight")
                    editor.press("ArrowRight")
                    editor.press("ControlOrMeta+Shift+End")

                for key in (None, "Tab", "Shift+Tab"):
                    if key:
                        editor.press(key)
                    expect(editor).to_be_focused()
                    lines = editor.locator(".cm-line")
                    expected = ["  " + line for line in text] if key == "Tab" else text
                    expect(lines).to_have_count(3)
                    for line, content in zip(lines.all(), expected):
                        expect(line).to_have_js_property("textContent", content)
                    # Compare the drawn caret to the browser's real text position,
                    # rather than to CodeMirror's own cached coordinates.
                    page.wait_for_function("""() => {
                        const editor = document.querySelector('[aria-label="Code editor"]');
                        const selection = getSelection();
                        if (!selection || !editor.contains(selection.focusNode)) return false;
                        const range = document.createRange();
                        range.setStart(selection.focusNode, selection.focusOffset);
                        range.collapse(true);
                        const text = range.getBoundingClientRect();
                        const caret = editor.closest('.cm-editor').querySelector('.cm-cursor').getBoundingClientRect();
                        return Math.abs(caret.x - text.x) < 2 && Math.abs(caret.y - text.y) < 2;
                    }""")

                    selections = page.locator(".editor-host .cm-selectionBackground")
                    expect(selections).to_have_count(3)
                    points = []
                    for line, selection in zip(lines.all(), selections.all()):
                        row = line.bounding_box()
                        rect = selection.bounding_box()
                        y = rect["y"] + rect["height"] / 2
                        # Compare selected whitespace with unselected left padding
                        # on that same row, including whichever row is active.
                        points.extend([
                            {"x": rect["x"] + rect["width"] - 3, "y": y},
                            {"x": row["x"] + 1, "y": y},
                        ])
                    colors = pixels(points)
                    for line in range(3):
                        assert colors[2 * line] != colors[2 * line + 1], (
                            f"Hidden selection: line={line + 1}, dark={dark}, "
                            f"backward={backward}, key={key}"
                        )

    finally:
        if theme.get_attribute("aria-pressed") != original_theme:
            theme.click()
        if history_was_open:
            page.get_by_role("button", name="History", exact=True).click()


def check_cursor_idle(browser, base):
    with browser.new_context() as reviewer, browser.new_context() as participant:
        owner = reviewer.new_page()
        guest = participant.new_page()
        owner.clock.install()
        guest.clock.install()
        create_suggested_room(owner, base)
        guest.goto(owner.url)
        guest.get_by_label("Display name", exact=True).fill("Sam")
        with guest.expect_response(
            lambda response: response.url == owner.url.replace("/r/", "/api/v1/rooms/") + "/clients"
            and response.request.method == "POST"
            and response.ok
        ) as registration:
            guest.get_by_role("button", name="Join room", exact=True).click()
        wait_synced(guest, "")
        settings = registration.value.json()["settings"]["presence"]
        editor = guest.get_by_label("Code editor")
        editor.fill("cursor test")
        wait_synced(owner, "cursor test")
        caret = owner.locator(".remote-caret")
        expect(caret).to_have_count(1)

        guest.clock.fast_forward(settings["cursor_idle_timeout_ms"] + 100)
        owner.clock.fast_forward(settings["cursor_idle_timeout_ms"] + 100)
        expect(caret).to_have_count(0)
        expect(owner.get_by_text("2 online", exact=True)).to_be_visible()
        owner.get_by_label("Code editor").fill("cursor test, peer edit")
        wait_synced(guest, "cursor test, peer edit")
        expect(caret).to_have_count(0)
        editor.press("Home")
        expect(caret).to_have_count(1)


if __name__ == "__main__":
    base = need("BASE_URL").rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        create_suggested_room(page, base)
        check_editor_keys(page)
        check_selection_rendering(page)
        check_cursor_idle(browser, base)
        create_room_without_suggestion(browser.new_page(), base)
        recover_from_taken_suggestion(browser.new_page(), base)
        browser.close()
    print("Room alias and editor shortcuts passed.")
