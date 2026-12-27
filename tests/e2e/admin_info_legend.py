"""Check idle and hovered InfoTab legends with deterministic history samples."""
import os
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright

BASE = os.environ['BASE_URL'].rstrip('/')
TOKEN = os.environ['POTAMPAD_E2E_ADMIN_TOKEN']

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page(viewport={'width': 1440, 'height': 950}, timezone_id='UTC', locale='en-US')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    now = datetime.now(timezone.utc).replace(microsecond=0)
    start = now - timedelta(seconds=60)
    end = now - timedelta(seconds=10)
    timestamps = [(start + timedelta(seconds=offset)).isoformat() for offset in (0, 25, 50)]
    history = {
        'timestamps': timestamps, 'step_ms': 25000,
        'oldest_at': timestamps[0], 'newest_at': timestamps[-1],
        'series': [
            {'name': 'potampad_process_resident_memory_bytes', 'type': 'gauge', 'labels': {}, 'values': [10, 20, None]},
            {'name': 'potampad_go_heap_bytes', 'type': 'gauge', 'labels': {}, 'values': [100, None, 0]},
        ],
    }
    page.route('**/api/v1/admin/metrics/history?*', lambda route: route.fulfill(json=history))
    page.goto(BASE + '/admin')
    page.get_by_label('Administration token').fill(TOKEN)
    page.get_by_role('button', name='Sign in', exact=True).click()
    page.get_by_role('button', name='Pause').click()
    page.get_by_label('From', exact=True).fill(start.replace(tzinfo=None).isoformat(timespec='seconds' if start.second else 'minutes'))
    page.get_by_label('To', exact=True).fill(end.replace(tzinfo=None).isoformat(timespec='seconds' if end.second else 'minutes'))
    page.get_by_role('button', name='Apply', exact=True).click()
    panel = page.get_by_role('article', name='Process memory')
    plot = panel.locator('.u-over')
    expect(plot).to_be_visible(timeout=15000)
    rss = panel.locator('.u-series').filter(has_text='RSS').locator('.u-value')
    heap = panel.locator('.u-series').filter(has_text='Go heap').locator('.u-value')
    expect(rss).to_have_text('20 B')
    expect(heap).to_have_text('0 B')
    expect(panel.get_by_text('Latest available', exact=True)).to_be_visible()
    plot.scroll_into_view_if_needed()
    box = plot.bounding_box()
    assert box
    page.mouse.move(box['x'] + 2, box['y'] + box['height'] / 2)
    expect(rss).to_have_text('10 B')
    expect(heap).to_have_text('100 B')
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
    expect(rss).to_have_text('20 B')
    expect(heap).to_have_text('N/A')
    page.mouse.move(2, 2)
    expect(rss).to_have_text('20 B')
    expect(heap).to_have_text('0 B')
    history['series'][0]['values'] = [10, 25, None]
    page.get_by_role('button', name='Refresh', exact=True).click()
    expect(rss).to_have_text('25 B')
    expect(heap).to_have_text('0 B')
    assert not errors, errors
    browser.close()
    print('InfoTab latest non-null legend, zero, hover gap, mouseleave and refresh passed')
