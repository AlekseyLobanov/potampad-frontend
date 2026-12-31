"""Verify that the shown room alias and live editor shortcuts work in a browser."""

import base64
from uuid import uuid4

from playwright.sync_api import TimeoutError, expect, sync_playwright

from river import need, wait_synced


def create_response(page, base, button):
    # A refused challenge prevents the room request altogether. Observe the
    # first failed step instead of waiting for a request that cannot occur.
    page_errors = []
    requests = []

    def record_request(request):
        if request.method == "POST":
            requests.append("challenge" if request.url == f"{base}/api/v1/protection/challenge"
                            else "rooms" if request.url == f"{base}/api/v1/rooms" else "other")

    def record_error(_error):
        page_errors.append(True)

    page.on("request", record_request)
    page.on("pageerror", record_error)
    try:
        expect(button).to_be_enabled()
        with page.expect_response(lambda response: response.request.method == "POST" and (
            response.url == f"{base}/api/v1/rooms" or
            (response.url == f"{base}/api/v1/protection/challenge" and not response.ok)
        )) as reply:
            button.click()
        response = reply.value
    except TimeoutError:
        raise AssertionError(f"Room creation response missing: POST steps={requests}, page errors={len(page_errors)}") from None
    finally:
        page.remove_listener("request", record_request)
        page.remove_listener("pageerror", record_error)
    step = "challenge" if response.url.endswith("/challenge") else "room creation"
    if response.status != 201 or step != "room creation":
        try:
            code = response.json().get("error", {}).get("code")
        except (ValueError, AttributeError):
            code = None
        if code not in ("invalid_request", "forbidden", "rate_limited", "proof_required", "invalid_proof", "session_required"):
            code = "unknown"
        raise AssertionError(f"{step}: HTTP {response.status}, code={code}")
    return response


def create_suggested_room(page, base):
    with page.expect_response(lambda response: response.url == f"{base}/api/v1/capabilities") as capabilities:
        page.goto(base)
    rules = capabilities.value.json()
    alias = rules["suggested_room_alias"]
    assert len(alias.split("-")) == rules["alias"]["word_count"]
    field = page.get_by_label("Room alias", exact=True)
    expect(field).to_have_value(alias)
    expect(page.locator("#alias-hint")).to_contain_text("We picked a room name for you. You can change it.")
    page.get_by_label("Display name", exact=True).fill("Alex")
    create = page.get_by_role("button", name="Create room", exact=True)
    expect(create).to_be_enabled()
    created = create_response(page, base, create)
    assert created.request.post_data_json["alias"] == alias
    assert created.json()["room"]["alias"] == alias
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
    created = create_response(page, base, page.get_by_role("button", name="Create room", exact=True))
    assert "alias" not in created.request.post_data_json
    alias = created.json()["room"]["alias"]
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
        endpoint = owner.url.replace("/r/", "/api/v1/rooms/")
        with guest.expect_response(
            lambda response: response.request.method == "POST" and (
                response.url == endpoint + "/clients" or
                (response.url == endpoint + "/join" and not response.ok)
            )
        ) as registration:
            guest.get_by_role("button", name="Join room", exact=True).click()
        step = "Join" if registration.value.url.endswith("/join") else "Client registration"
        assert registration.value.url == endpoint + "/clients" and registration.value.status == 201, f"{step}: HTTP {registration.value.status}"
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
        avatar = owner.get_by_role("button", name="Go to cursor of Sam")
        expect(avatar.locator("..")).to_have_attribute("title", "Sam")
        avatar.hover()
        expect(caret).to_have_class("remote-caret remote-caret-highlighted")
        expect(caret).to_have_attribute("data-label", "Sam")
        owner.mouse.move(10, 100)
        expect(caret).to_have_count(0)
        owner.get_by_label("Code editor").fill("cursor test, peer edit")
        wait_synced(guest, "cursor test, peer edit")
        expect(caret).to_have_count(0)
        editor.press("Home")
        expect(caret).to_have_count(1)

        # The target is beyond the observer's rendered viewport. Scrolling
        # must preserve the observer's selection and reveal the idle target.
        text = "\n".join(f"# line {index}" for index in range(1, 151))
        editor.fill(text)
        editor.press("Control+End")
        expect(owner.get_by_text("150 lines", exact=False)).to_be_visible()
        local_editor = owner.get_by_label("Code editor")
        local_editor.press("Control+Home")
        local_editor.press("Shift+ArrowRight")
        expect(owner.get_by_text("Ln 1, Col 2", exact=True)).to_be_visible()
        guest.clock.fast_forward(settings["cursor_idle_timeout_ms"] + 100)
        owner.clock.fast_forward(settings["cursor_idle_timeout_ms"] + 100)
        expect(caret).to_have_count(0)
        avatar.click()
        expect(caret).to_be_in_viewport()
        expect(caret).to_have_class("remote-caret remote-caret-highlighted")
        expect(owner.get_by_text("Ln 1, Col 2", exact=True)).to_be_visible()
        owner.mouse.move(10, 100)
        expect(caret).to_have_count(0)

        # Keyboard activation also reveals and navigates to the target.
        local_editor.press("Control+Home")
        avatar.focus()
        expect(avatar).to_be_focused()
        avatar.press("Enter")
        expect(caret).to_be_in_viewport()
        expect(owner.get_by_text("Ln 1, Col 1", exact=True)).to_be_visible()

        with browser.new_context() as another:
            other = another.new_page()
            other.goto(owner.url)
            other.get_by_label("Display name", exact=True).fill("Casey")
            other.get_by_role("button", name="Join room", exact=True).click()
            casey = owner.get_by_role("button", name="Go to cursor of Casey")
            expect(casey).to_be_visible()
            local_editor.press("Control+Home")
            casey.hover()
            expect(owner.locator('.remote-caret-highlighted[data-label="Casey"]')).to_be_visible()
            avatar.focus()
            avatar.press("Enter")
            expect(owner.locator('.remote-caret-highlighted[data-label="Sam"]')).to_be_in_viewport()
            expect(owner.locator('.remote-caret-highlighted[data-label="Casey"]')).to_have_count(0)
            casey.click()
            expect(owner.locator('.remote-caret-highlighted[data-label="Casey"]')).to_be_in_viewport()
            expect(owner.locator('.remote-caret-highlighted[data-label="Sam"]')).to_have_count(0)


def check_cursor_label_geometry(browser, base):
    """Check painted labels at scroll boundaries, including the fallback count."""
    with browser.new_context(viewport={"width": 390, "height": 700}) as reviewer, browser.new_context() as participant:
        owner = reviewer.new_page()
        guest = participant.new_page()
        create_suggested_room(owner, base)
        guest.goto(owner.url)
        guest.get_by_label("Display name", exact=True).fill("Sam")
        guest.get_by_role("button", name="Join room", exact=True).click()
        wait_synced(guest, "")
        editor = guest.get_by_label("Code editor")
        text = "\n".join(f"# short {i:02}" if i % 2 == 0 else f"# print(0123456789) {i:02}" for i in range(80))
        editor.fill(text)
        expect(owner.locator(".document-size")).to_contain_text("80 lines")
        scroller = owner.locator(".live-surface .cm-scroller")
        caret = owner.locator('.remote-caret[data-label="Sam"]')
        label = owner.locator(".remote-label-overlay span").filter(has_text="Sam")
        fallback = owner.locator(".cursor-fallback summary")

        def move_to_row(row):
            editor.press("Control+Home")
            for _ in range(row):
                editor.press("ArrowDown")
            editor.press("Home")
            scroller.evaluate("(el, row) => el.scrollTop = Math.max(0, (row - 4) * parseFloat(getComputedStyle(el).lineHeight))", row)
            owner.wait_for_function("""row => {
              const caret = document.querySelector('.remote-caret[data-label="Sam"]');
              return caret?.closest('.cm-line')?.textContent === '# short ' + String(row).padStart(2, '0');
            }""", arg=row)
            expect(caret).to_be_in_viewport()

        def place_at_edge(edge):
            # Leave two pixels of the caret visible at either edge.
            scroller.evaluate("""(scroll, edge) => {
              const caret = scroll.querySelector('.remote-caret[data-label="Sam"]');
              const r = caret.getBoundingClientRect();
              const viewport = scroll.getBoundingClientRect();
              scroll.scrollTop += edge === 'top'
                ? r.bottom - viewport.top - 2
                : r.top - (viewport.top + scroll.clientHeight - 2);
            }""", edge)
            owner.wait_for_function("""edge => {
              const scroll = document.querySelector('.live-surface .cm-scroller');
              const caret = scroll.querySelector('.remote-caret[data-label="Sam"]');
              if (!caret) return false;
              const r = caret.getBoundingClientRect();
              const viewport = scroll.getBoundingClientRect();
              const bottom = viewport.top + scroll.clientHeight;
              return edge === 'top' ? r.top < viewport.top && r.bottom > viewport.top
                : r.top < bottom && r.bottom > bottom;
            }""", arg=edge)

        def assert_label_geometry():
            expect(label).to_be_visible()
            # Compare actual rendered label bounds to the caret's visual row
            # and text rectangles on both adjacent logical rows.
            owner.wait_for_function("""() => {
              const caret = document.querySelector('.remote-caret[data-label="Sam"]');
              const label = [...document.querySelectorAll('.remote-label-overlay span')].find(el => el.textContent === 'Sam');
              const scroll = caret?.closest('.cm-scroller');
              if (!caret || !label || !scroll) return false;
              const r = label.getBoundingClientRect(), c = caret.getBoundingClientRect();
              const viewport = scroll.getBoundingClientRect();
              const row = caret.closest('.cm-line');
              if (!row || r.top < viewport.top || r.bottom > viewport.top + scroll.clientHeight ||
                  Math.abs((r.top + r.bottom) / 2 - (c.top + c.bottom) / 2) > 4) return false;
              const ownRange = document.createRange();
              ownRange.selectNodeContents(row);
              const middle = (c.top + c.bottom) / 2;
              for (const box of ownRange.getClientRects()) {
                if (box.top <= middle && box.bottom >= middle && r.left < box.right + 4)
                  return false;
              }
              for (const neighbor of [row.previousElementSibling, row.nextElementSibling]) {
                if (!neighbor?.classList.contains('cm-line')) continue;
                const range = document.createRange();
                range.selectNodeContents(neighbor);
                for (const box of range.getClientRects()) {
                  if (r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top)
                    return false;
                }
              }
              return true;
            }""")

        for font, size in (("JetBrains Mono", "12"), ("Fira Code", "20")):
            owner.get_by_role("button", name="Editor", exact=True).click()
            settings = owner.get_by_role("dialog", name="Editor settings")
            settings.get_by_label("Font", exact=True).select_option(font)
            settings.get_by_label("Font size").select_option(size)
            settings.get_by_role("button", name="Save", exact=True).click()

            move_to_row(0)
            scroller.evaluate("(el) => el.scrollTop = 0")
            assert_label_geometry()
            place_at_edge("top")
            expect(label).to_have_count(0)
            expect(fallback).to_have_text("1 cursor")
            expect(fallback).to_have_accessible_name("1 remote cursor")
            scroller.evaluate("(el) => el.scrollTop = 0")
            assert_label_geometry()

            move_to_row(40)
            assert_label_geometry()
            place_at_edge("bottom")
            expect(label).to_have_count(0)
            expect(fallback).to_have_text("1 cursor")
            scroller.evaluate("(el) => el.scrollTop += 35")
            assert_label_geometry()

        # Both remote carets at the partially visible first row fall back.
        move_to_row(0)
        scroller.evaluate("(el) => el.scrollTop = 0")
        with browser.new_context() as another:
            other = another.new_page()
            other.goto(owner.url)
            other.get_by_label("Display name", exact=True).fill("Casey")
            other.get_by_role("button", name="Join room", exact=True).click()
            expect(other.get_by_text("Synced", exact=True)).to_be_visible()
            other.get_by_label("Code editor").press("Control+Home")
            expect(owner.locator('.remote-caret[data-label="Casey"]')).to_be_visible()
            place_at_edge("top")
            expect(fallback).to_have_text("2 cursors")
            expect(fallback).to_have_accessible_name("2 remote cursors")
            fallback.click()
            expect(owner.locator(".cursor-fallback li")).to_have_count(2)
        expect(fallback).to_have_text("1 cursor", timeout=15000)
        expect(fallback).to_have_accessible_name("1 remote cursor")
        expect(owner.locator(".cursor-fallback li")).to_have_count(1)


if __name__ == "__main__":
    base = need("BASE_URL").rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        create_suggested_room(page, base)
        check_editor_keys(page)
        check_selection_rendering(page)
        check_cursor_idle(browser, base)
        check_cursor_label_geometry(browser, base)
        create_room_without_suggestion(browser.new_page(), base)
        recover_from_taken_suggestion(browser.new_page(), base)
        browser.close()
    print("Room alias and editor shortcuts passed.")
