"""Health polling remains independent of metrics/history on a disposable stand."""
import os
import re
from datetime import datetime, timezone
from playwright.sync_api import expect, sync_playwright

BASE = os.environ["BASE_URL"].rstrip("/")
TOKEN = os.environ["POTAMPAD_E2E_ADMIN_TOKEN"]
HEALTH = "**/api/v1/admin/health"

def login(page):
    page.goto(BASE + "/admin")
    page.get_by_label("Administration token").fill(TOKEN)
    page.get_by_role("button", name="Sign in", exact=True).click()

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for endpoint in ("**/api/v1/admin/metrics", "**/api/v1/admin/metrics/history?*"):
        page = browser.new_page(viewport={"width": 1440, "height": 950})
        held = []
        page.route(endpoint, lambda route: held.append(route))
        with page.expect_request(lambda request: (
            request.url.endswith("/admin/metrics") if endpoint.endswith("/metrics")
            else "/admin/metrics/history?" in request.url
        )):
            login(page)
        pill = page.locator(".health-pill")
        expect(pill).to_have_text("ok")
        assert held, "Metrics request was not intercepted"
        payload = {"status": "unavailable", "live": True, "ready": False,
                   "checked_at": datetime.now(timezone.utc).isoformat(),
                   "checks": {"database": {"status": "failed", "reason": "timeout"}}}
        page.route(HEALTH, lambda route: route.fulfill(json=payload))
        with page.expect_response(lambda response: response.url.endswith("/admin/health"), timeout=8500):
            pass
        expect(pill).to_have_text("unavailable")
        expect(page.get_by_text("Metrics could not be refreshed.", exact=False)).to_be_visible(timeout=12000)
        expect(pill).to_have_text("unavailable")
        page.close()

    page = browser.new_page(viewport={"width": 1440, "height": 950})
    requests = []
    page.on("request", lambda request: requests.append(request.url) if request.url.endswith("/admin/health") else None)
    login(page)
    pill = page.locator(".health-pill")
    expect(pill).to_have_text("ok")
    page.get_by_role("button", name="Pause", exact=True).click()
    expect(page.get_by_role("button", name="Resume", exact=True)).to_be_visible()
    count = len(requests)
    expect(pill).to_have_text("Health data stale", timeout=12500)
    assert len(requests) == count, "Health continued polling while paused"
    expect(pill).not_to_have_class(re.compile(r"\bgood\b"))
    page.get_by_role("button", name="Refresh", exact=True).click()
    expect(pill).to_have_text("ok")
    page.get_by_role("button", name="Resume", exact=True).click()
    with page.expect_response(lambda response: response.url.endswith("/admin/health"), timeout=8500):
        pass
    page.get_by_role("button", name="Sign out").click()
    expect(pill).to_have_count(0)
    browser.close()
    print("Independent health polling, timeout, pause/stale, resume, logout: PASS")
