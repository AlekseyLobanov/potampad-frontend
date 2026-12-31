"""Room Group UI regressions against a disposable candidate instance.

BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN are required. The instance must support
Room Groups and managed reviewer links. This test creates synthetic rooms.
"""

import os
import time
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

BASE = os.environ['BASE_URL'].rstrip('/')
TOKEN = os.environ['POTAMPAD_E2E_ADMIN_TOKEN']
HEADERS = {'Origin': BASE, 'X-PotamPad-CSRF': '1'}


def button(page, name):
    return page.get_by_role('button', name=name, exact=True)


def wait_held(page, held):
    deadline = time.monotonic() + 5
    while not held:
        assert time.monotonic() < deadline, 'delayed request was not intercepted'
        page.wait_for_timeout(10)


def create(context, resource, data):
    response = context.request.post(
        f'{BASE}/api/v1/manage/{resource}',
        headers={**HEADERS, 'Idempotency-Key': str(uuid4())},
        data=data,
    )
    assert response.status == 201, (resource, response.status)
    return response.json()


def assert_sort_keeps_position(page):
    rows = page.locator('#admin-groups table tbody tr')
    expect(rows).to_have_count(50)
    activity = page.get_by_role('button', name='Activity', exact=False)
    activity.scroll_into_view_if_needed()
    scroll = page.locator('.admin-layout')
    before = scroll.evaluate('(element) => element.scrollTop')
    assert before > 0
    held = []

    def hold_activity(route):
        if 'sort=activity' in route.request.url:
            held.append(route)
        else:
            route.continue_()

    pattern = '**/manage/**/rooms?*'
    page.route(pattern, hold_activity)
    activity.click()
    expect(activity).to_be_focused()
    expect(rows).to_have_count(50)
    wait_held(page, held)
    assert abs(scroll.evaluate('(element) => element.scrollTop') - before) < 3
    held.pop().continue_()
    expect(page.locator('#admin-groups th[aria-sort=ascending]')).to_contain_text('Activity')
    expect(activity).to_be_focused()
    assert abs(scroll.evaluate('(element) => element.scrollTop') - before) < 3

    activity.click()
    expect(rows).to_have_count(50)
    wait_held(page, held)
    held.pop().fulfill(status=503, json={})
    expect(page.get_by_text('The request could not be completed. Try again.', exact=True)).to_be_visible()
    expect(page.locator('#admin-groups th[aria-sort=ascending]')).to_contain_text('Activity')
    expect(activity).to_be_focused()
    assert abs(scroll.evaluate('(element) => element.scrollTop') - before) < 3
    page.unroute(pattern, hold_activity)

    activity.click()
    expect(page.locator('#admin-groups th[aria-sort=descending]')).to_contain_text('Activity')
    expect(activity).to_be_focused()
    assert abs(scroll.evaluate('(element) => element.scrollTop') - before) < 3
    button(page, 'Load more rooms').click()
    expect(rows).to_have_count(51)


def create_and_read_invite(page):
    button(page, 'Create room').click()
    dialog = page.get_by_role('dialog')
    dialog.get_by_label('Private title').fill('UI regression room')
    dialog.get_by_label('Task content').fill('print(1)')
    attempts = []
    creations = []
    page.on('request', lambda request: creations.append(1)
            if request.method == 'POST' and request.url.endswith('/manage/rooms') else None)

    def issue(route):
        attempts.append(1)
        if len(attempts) == 1:
            route.fulfill(status=503, json={})
        else:
            route.continue_()

    pattern = '**/manage/rooms/*/reviewer-links'
    page.route(pattern, issue)
    button(dialog, 'Create room').click()
    expect(page.get_by_role('heading', name='Room created')).to_be_visible()
    participant = dialog.get_by_label('Participant link', exact=True)
    reviewer = dialog.get_by_label('Reviewer link', exact=True)
    expect(participant).to_be_visible()
    button(dialog, 'Retry reviewer link').click()
    expect(reviewer).to_be_visible()
    expect(dialog.get_by_text("Keep your reviewer link private. It gives access to room history and management.", exact=True)).to_be_visible()
    expect(dialog.get_by_label("Reviewer secret", exact=True)).to_have_count(0)
    assert len(creations) == 1 and len(attempts) == 2
    participant_url = participant.input_value()
    reviewer_url = reviewer.input_value()
    assert participant_url.startswith(BASE + '/r/')
    assert reviewer_url.startswith(participant_url + '#reviewer=')
    assert parse_qs(urlparse(reviewer_url).fragment)['reviewer'][0]

    if not page.evaluate('isSecureContext'):
        copy = button(dialog, 'Copy reviewer link')
        copy.evaluate("element => element.addEventListener('click', () => document.activeElement.blur(), {capture: true, once: true})")
        copy.click()
        expect(dialog.get_by_text('Reviewer link copied.', exact=True)).to_be_visible()
        dialog.evaluate("element => { const field = document.createElement('input'); field.id = 'clipboard-check'; element.append(field); field.focus(); }")
        check = dialog.locator('#clipboard-check')
        check.press('Control+V')
        expect(check).to_have_value(reviewer_url)
        check.evaluate('element => element.remove()')

    page.evaluate("Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw new Error('test')}}})")
    button(dialog, 'Copy reviewer link').click()
    expect(dialog.get_by_text('Copy the reviewer link from the field.')).to_be_visible()
    assert len(attempts) == 2
    for width in (1280, 390):
        page.set_viewport_size({'width': width, 'height': 800})
        done = button(dialog, 'Done')
        expect(done).to_be_in_viewport()
        field, footer = reviewer.bounding_box(), done.bounding_box()
        assert footer['y'] - field['y'] - field['height'] >= 12
    button(dialog, 'Done').click()
    expect(dialog).to_have_count(0)
    page.set_viewport_size({'width': 1280, 'height': 800})
    page.unroute(pattern, issue)
    return reviewer_url


def assert_reviewer_card(browser, url):
    page = browser.new_context(viewport={'width': 1280, 'height': 800}).new_page()
    page.goto(url)
    button(page, 'Enter live room').click()
    page.get_by_label('Display name', exact=True).fill('Reviewer')
    button(page, 'Join room').click()
    info = page.get_by_label('Task information', exact=True)
    info.click()
    card = page.locator('.metadata-popover')
    expect(button(card, 'Edit title')).to_be_visible()
    expect(card.get_by_text('Visible to reviewers only.', exact=True)).to_be_visible()
    expect(card.get_by_text('Private task information', exact=True)).to_have_count(0)
    expect(card.get_by_text('Admissions include offline', exact=False)).to_have_count(0)
    outside = page.locator('.editor-head')
    outside.click(position={'x': 40, 'y': 10})
    expect(card).to_be_hidden()
    info.click()
    patches = []
    page.on('request', lambda request: patches.append(1)
            if request.method == 'PATCH' and request.url.endswith('/metadata') else None)
    button(card, 'Edit title').click()
    card.get_by_label('Title', exact=True).fill('Updated title')
    outside.click(position={'x': 40, 'y': 10})
    expect(card).to_be_hidden()
    toast = page.locator('.room-feedback').get_by_text('Saved', exact=True)
    expect(toast).to_be_visible()
    assert len(patches) == 1
    info.click()
    button(card, 'Edit notes').click()
    expect(toast).to_have_count(0, timeout=750)
    card.get_by_label('Notes', exact=True).fill('Keep this draft')

    def fail_patch(route):
        if route.request.method == 'PATCH':
            route.fulfill(status=503, json={})
        else:
            route.continue_()

    page.route('**/metadata', fail_patch)
    outside.click(position={'x': 40, 'y': 10})
    expect(card.get_by_label('Notes', exact=True)).to_have_value('Keep this draft')
    expect(button(card, 'Retry')).to_be_visible()
    expect(toast).to_have_count(0)
    page.unroute('**/metadata', fail_patch)
    page.set_viewport_size({'width': 390, 'height': 800})
    button(card, 'Retry').click()
    expect(toast).to_be_in_viewport()
    if os.environ.get('SCREENSHOT_DIR'):
        page.screenshot(path=os.environ['SCREENSHOT_DIR'] + '/reviewer-saved-390.png')
    expect(button(card, 'Edit notes')).to_contain_text('Keep this draft')
    expect(card.get_by_text('Saved', exact=True)).to_have_count(0)
    expect(toast).to_have_count(0, timeout=3500)
    page.context.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    context = browser.new_context(viewport={'width': 1280, 'height': 800})
    login = context.request.post(BASE + '/api/v1/admin/session', headers=HEADERS, data={'token': TOKEN})
    assert login.status == 200
    title = 'UI regression ' + uuid4().hex[:8]
    group = create(context, 'groups', {'title': title})
    for i in range(12):
        create(context, 'groups', {'title': f'{title} filler {i}'})
    for i in range(51):
        create(context, 'rooms', {'group_id': group['id'], 'title': f'Room {i:02}'})
    page = context.new_page()
    page.goto(BASE + '/admin')
    button(page, 'Rooms').click()
    normal_sort = page.get_by_role('button', name='Last activity', exact=False)
    normal_sort.click()
    expect(page.locator('th[aria-sort=ascending]')).to_contain_text('Last activity')
    expect(normal_sort).to_be_focused()
    button(page, 'Room Groups').click()
    expect(page.locator('#admin-groups .group').first).to_be_visible()
    expect(button(page, 'Create group')).to_be_enabled()
    target = button(page, title)
    for _ in range(10):
        if target.count():
            break
        button(page, 'Load more groups').click()
        expect(button(page, 'Create group')).to_be_enabled()
    target.click()
    assert_sort_keeps_position(page)
    reviewer_url = create_and_read_invite(page)
    assert_reviewer_card(browser, reviewer_url)
    actions = page.get_by_role('region', name='Group actions')
    expect(actions.get_by_text('I confirm this action', exact=False)).to_have_count(0)
    expect(button(actions, 'Apply group action')).to_be_enabled()
    with page.expect_response(lambda response: response.url.endswith('/actions') and response.request.method == 'POST') as accepted:
        button(actions, 'Apply group action').click()
    assert accepted.value.ok
    expect(actions.get_by_role('status')).to_contain_text('completed', timeout=15000)
    browser.close()
    print('Room Group sort, invite, group action and reviewer card regressions passed')
