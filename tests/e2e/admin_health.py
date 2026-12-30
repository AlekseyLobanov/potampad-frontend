"""Health diagnosis on a disposable instance with metrics disabled.

BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN are required.
"""
import os
from datetime import datetime, timezone

from playwright.sync_api import Error, expect, sync_playwright

BASE = os.environ["BASE_URL"].rstrip("/")
TOKEN = os.environ["POTAMPAD_E2E_ADMIN_TOKEN"]
PATH = "**/api/v1/admin/health"

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width in (1440, 390):
        page = browser.new_page(viewport={"width": width, "height": 900}, has_touch=width == 390)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(BASE + "/admin")
        page.get_by_label("Administration token").fill(TOKEN)
        page.get_by_role("button", name="Sign in", exact=True).click()
        region = page.get_by_role("region", name="Instance health")
        trigger = page.get_by_role("button", name="Instance health details")
        expect(page.locator(".health-pill")).to_have_text("ok")
        expect(region).to_have_count(0)
        metrics = page.get_by_text("Metrics are disabled", exact=True)
        expect(metrics).to_be_visible()
        before = metrics.bounding_box()["y"]

        def open_health():
            if width == 390:
                trigger.tap()
            else:
                trigger.hover()
            expect(region).to_be_visible()

        open_health()
        expect(region).to_contain_text("Live: yes · Ready: yes")
        assert abs(metrics.bounding_box()["y"] - before) < 1, "Opening details shifted dashboard"
        box = region.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= width + 1
        if width == 1440:
            region.hover()
            expect(region).to_be_visible()
            page.mouse.move(5, 5)
            expect(region).to_have_count(0)
            trigger.focus()
            page.keyboard.press("Shift+Tab")
            page.keyboard.press("Tab")
            expect(trigger).to_be_focused()
            expect(region).to_be_visible()
            page.keyboard.press("Escape")
            expect(region).to_have_count(0)
            open_health()
        else:
            page.get_by_role("heading", name="System overview").tap()
            expect(region).to_have_count(0)
            open_health()
        expect(region).to_contain_text("database writable")
        expect(region).to_contain_text("unsupported for this database")
        assert region.evaluate("(element) => element.scrollWidth <= element.clientWidth + 1")
        refresh = page.get_by_role("button", name="Refresh", exact=True)

        def close_health():
            page.get_by_role("heading", name="System overview").click()
            expect(region).to_have_count(0)

        for state, ready, checks, text in (
            ("degraded", True, {"archive": {"status": "degraded", "reason": "last_run_failed",
                                            "last_success_at": "2026-12-30T12:00:00Z"}}, "Last scheduled operation failed"),
            ("unavailable", False, {"database": {"status": "failed", "reason": "timeout"}}, "Check timed out"),
            ("ok", True, {"history": {"status": "unknown"}}, "unknown"),
        ):
            payload = {"status": state, "live": True, "ready": ready,
                       "checked_at": datetime.now(timezone.utc).isoformat(), "checks": checks}
            page.route(PATH, lambda route: route.fulfill(json=payload))
            close_health()
            refresh.click()
            expect(page.locator(".health-pill")).to_have_text(state)
            open_health()
            expect(region).to_contain_text(text)
            expect(region).to_contain_text("Ready: " + ("yes" if ready else "no"))
            expect(page.locator(".health-pill")).to_have_text(state)
            if state == "degraded":
                expect(region).to_contain_text("Last success")
            expect(refresh).to_be_enabled()
            page.unroute(PATH)
        page.route(PATH, lambda route: route.abort())
        close_health()
        refresh.click()
        expect(page.get_by_text("Health data stale", exact=True)).to_be_visible()
        open_health()
        expect(region).to_contain_text("· stale")
        expect(refresh).to_be_enabled()
        page.unroute(PATH)
        page.route(PATH, lambda route: route.fulfill(status=404, json={}))
        close_health()
        refresh.click()
        expect(page.get_by_text("Diagnostics unavailable on this server.", exact=True)).to_be_visible()
        expect(region).to_have_count(0)
        expect(refresh).to_be_enabled()
        page.unroute(PATH)
        refresh.click()
        expect(page.locator(".health-pill")).to_have_text("ok")
        open_health()
        expect(region).to_contain_text("Ready: yes")
        # Hold a refresh until the session has changed. Its late response must
        # never replace a fresh report or reappear after logout.
        expect(refresh).to_be_enabled()
        pending = []
        close_health()
        page.route(PATH, lambda route: pending.append(route), times=1)
        with page.expect_request(lambda request: request.url.endswith("/admin/health")):
            refresh.click()
        page.get_by_role("button", name="Sign out").click()
        expect(region).to_have_count(0)
        expect(page.get_by_role("button", name="Sign in", exact=True)).to_be_visible()
        page.get_by_label("Administration token").fill(TOKEN)
        page.get_by_role("button", name="Sign in", exact=True).click()
        expect(page.locator(".health-pill")).to_have_text("ok")
        open_health()
        expect(region).to_contain_text("Ready: yes")
        assert pending, "Health refresh was not intercepted"
        try:
            pending[0].fulfill(json={"status": "unavailable", "live": True, "ready": False,
                                     "checked_at": "2026-12-30T12:00:00Z",
                                     "checks": {"database": {"status": "failed", "reason": "timeout"}}})
        except Error:
            # Aborting the earlier request on unmount is also a valid outcome.
            pass
        expect(region).to_contain_text("Ready: yes")
        expect(region).not_to_contain_text("Check timed out")
        page.get_by_role("button", name="Sign out").click()
        expect(region).to_have_count(0)
        assert not errors, errors
        page.close()
    # A short viewport must scroll the report itself, never extend the dashboard.
    for width, height, touch in ((761, 500, False), (760, 500, False), (320, 480, True), (390, 320, True)):
        page = browser.new_page(viewport={"width": width, "height": height}, has_touch=touch)
        page.goto(BASE + "/admin")
        page.get_by_label("Administration token").fill(TOKEN)
        page.get_by_role("button", name="Sign in", exact=True).click()
        trigger = page.get_by_role("button", name="Instance health details")
        region = page.get_by_role("region", name="Instance health")
        expect(trigger).to_be_visible()
        trigger.scroll_into_view_if_needed()
        layout = page.locator(".admin-layout")
        before = layout.evaluate("(e) => [e.scrollHeight, e.scrollTop]")
        if touch:
            trigger.tap()
        else:
            trigger.hover()
        expect(region).to_be_visible()
        box = region.bounding_box()
        assert box["x"] >= 0 and box["x"] + box["width"] <= width + 1
        assert box["y"] >= 0 and box["y"] + box["height"] <= height + 1
        assert layout.evaluate("(e) => [e.scrollHeight, e.scrollTop]") == before
        region.evaluate("(e) => e.scrollTop = e.scrollHeight")
        last = region.get_by_text("runtime settings", exact=True)
        expect(last).to_be_in_viewport()
        assert layout.evaluate("(e) => [e.scrollHeight, e.scrollTop]") == before
        page.keyboard.press("Escape")
        expect(region).to_have_count(0)
        page.close()
    browser.close()
    print("Admin health desktop/mobile, metrics off, states, stale, old backend, logout: PASS")
