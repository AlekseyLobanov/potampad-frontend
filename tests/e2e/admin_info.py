"""Operational dashboard on a disposable instance with metrics and history enabled.

BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN are required. No room changes are made.
"""
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

BASE = os.environ['BASE_URL'].rstrip('/')
TOKEN = os.environ['POTAMPAD_E2E_ADMIN_TOKEN']

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={'width': 1440, 'height': 950}, timezone_id='UTC', locale='en-US')
    errors = []
    requests = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda request: requests.append(request.url) if '/admin/metrics' in request.url else None)
    page.goto(BASE + '/admin')
    page.get_by_label('Administration token').fill(TOKEN)
    page.get_by_role('button', name='Sign in', exact=True).click()
    nav = page.get_by_role('navigation', name='Administration')
    info = nav.get_by_role('button', name='Info', exact=True)
    expect(nav.get_by_role('button').first).to_have_text('Info')
    expect(info).to_have_attribute('aria-current', 'page')
    expect(page.get_by_role('heading', name='System overview')).to_be_visible()
    time_range = page.get_by_label('Time range')
    expect(time_range).to_have_value('15m')
    expect(page.get_by_label('Auto-refresh')).to_have_value('5')
    expect(page.get_by_role('article', name='Process memory').locator('.u-over')).to_be_visible(timeout=20000)
    initial = page.get_by_label('From', exact=True).input_value()
    time_range.select_option('5m')
    expect(time_range).to_have_value('5m')
    expect(page.get_by_label('From', exact=True)).not_to_have_value(initial)
    page.get_by_role('button', name='Pause').click()
    expect(page.get_by_role('button', name='Resume')).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    count = len(requests)
    page.wait_for_timeout(5500)
    assert len(requests) == count, 'Metrics continued polling while paused'
    page.get_by_role('button', name='Refresh', exact=True).click()
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    assert len(requests) > count
    plot = page.get_by_role('article', name='Process memory').locator('.u-over')
    expect(plot).to_be_visible()
    plot.scroll_into_view_if_needed()
    box = plot.bounding_box()
    assert box and box['width'] > 50
    page.mouse.move(box['x'] + box['width'] * 0.30, box['y'] + box['height'] * 0.5)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] * 0.75, box['y'] + box['height'] * 0.5, steps=8)
    page.mouse.up()
    expect(time_range).to_have_value('absolute')
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    start = datetime.fromisoformat(page.get_by_label('From', exact=True).input_value())
    end = datetime.fromisoformat(page.get_by_label('To', exact=True).input_value())
    assert timedelta(0) < end-start < timedelta(minutes=5)
    page.get_by_role('button', name='Zoom out').click()
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    # Editing the dates must create a fixed range that survives a refresh.
    current = datetime.now(timezone.utc).replace(tzinfo=None, microsecond=0)
    custom_from = (current - timedelta(minutes=2)).isoformat()
    custom_to = (current - timedelta(seconds=15)).isoformat()
    page.get_by_label('From', exact=True).fill(custom_from)
    page.get_by_label('To', exact=True).fill(custom_to)
    page.get_by_role('button', name='Apply', exact=True).click()
    expect(time_range).to_have_value('absolute')
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    page.get_by_role('button', name='Refresh', exact=True).click()
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    assert datetime.fromisoformat(page.get_by_label('From', exact=True).input_value()) == datetime.fromisoformat(custom_from)
    assert datetime.fromisoformat(page.get_by_label('To', exact=True).input_value()) == datetime.fromisoformat(custom_to)
    page.get_by_role('button', name='Reset').click()
    expect(time_range).to_have_value('15m')
    page.get_by_role('button', name='Resume').click()
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    if os.environ.get('SCREENSHOT_DIR'):
        output = Path(os.environ['SCREENSHOT_DIR'])
        output.mkdir(parents=True, exist_ok=True)
        page.locator('.admin-layout').evaluate('(element) => { element.scrollTop = 0 }')
        page.screenshot(path=str(output / 'infotab.png'))
    nav.get_by_role('button', name='Rooms', exact=True).click()
    expect(page.get_by_label('Search by alias')).to_be_visible()
    count = len(requests)
    page.wait_for_timeout(5500)
    assert len(requests) == count, 'Metrics continued polling when Info was hidden'
    nav.get_by_role('button', name='Settings', exact=True).click()
    metrics = page.get_by_role('region', name='Metrics configuration')
    expect(metrics).to_contain_text('Configured on the server. Restart required to apply changes.')
    expect(metrics).to_contain_text('Memory limit')
    expect(metrics.locator('input, select, button')).to_have_count(0)
    page.get_by_role('button', name='Sign out').click()
    expect(page.get_by_role('button', name='Sign in', exact=True)).to_be_visible()
    page.get_by_label('Administration token').fill(TOKEN)
    page.get_by_role('button', name='Sign in', exact=True).click()
    expect(info).to_have_attribute('aria-current', 'page')
    # Simulate the session expiring during polling.
    expect(page.get_by_role('button', name='Refresh', exact=True)).to_be_enabled(timeout=15000)
    page.route('**/api/v1/admin/metrics', lambda route: route.fulfill(status=401, json={'error': {'code': 'admin_session_required'}}))
    page.get_by_role('button', name='Refresh', exact=True).click()
    expect(page.get_by_role('button', name='Sign in', exact=True)).to_be_visible()
    expect(page.get_by_role('alert')).to_contain_text('Sign in again')
    page.unroute('**/api/v1/admin/metrics')
    # Configured history can be enabled even when global metrics are off.
    disabled = {'enabled': False, 'history_enabled': False,
                'history_configured_enabled': True, 'path': '/custom/scrape',
                'sample_interval_ms': 5000, 'retention_ms': 21600000,
                'max_memory_bytes': 3000000, 'used_memory_bytes': 0,
                'oldest_at': None, 'newest_at': None, 'collected_at': None,
                'sources': {'metrics.path': 'toml', 'metrics.history.enabled': 'environment'},
                'series': []}
    page.route('**/api/v1/admin/metrics', lambda route: route.fulfill(json=disabled))
    page.reload()
    expect(info).to_have_attribute('aria-current', 'page')
    expect(page.get_by_text('Metrics are disabled', exact=True)).to_be_visible(timeout=15000)
    nav.get_by_role('button', name='Settings', exact=True).click()
    expect(metrics).to_contain_text('/custom/scrape')
    expect(metrics).to_contain_text('Inactive while collection is disabled')
    expect(metrics).to_contain_text('Environment')
    expect(metrics.locator('input, select, button')).to_have_count(0)
    # A globally enabled exporter with disabled history still displays current values.
    disabled.update({'enabled': True, 'history_configured_enabled': False,
                     'series': [{'name': 'potampad_process_resident_memory_bytes',
                                 'type': 'gauge', 'labels': {}, 'value': 1024}]})
    page.reload()
    expect(page.get_by_text('History is disabled', exact=True)).to_be_visible(timeout=15000)
    expect(page.get_by_text('1 KiB', exact=True)).to_be_visible()
    expect(page.locator('.uplot')).to_have_count(0)
    assert not errors, errors
    browser.close()
    print('Info dashboard default, charts, range zoom, refresh/pause, read-only settings, session expiry passed')
