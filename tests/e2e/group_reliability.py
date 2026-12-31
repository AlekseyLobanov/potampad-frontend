"""Accepted actions, delayed room lists and reviewer drafts on a disposable DB.

Run with BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN. No production instance: this
suite creates synthetic groups, extends time limits and closes rooms.
"""
import argparse
import os
import re
import time
from uuid import uuid4
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

BASE = os.environ['BASE_URL'].rstrip('/')
HEADERS = {'Origin': BASE, 'X-PotamPad-CSRF': '1'}
# Reuse only the administrative credential in this disposable suite. Room
# cookies and local storage stay isolated; explicit logout still revokes it.
_admin_cookies = []


def button(page, name):
    return page.get_by_role('button', name=name, exact=True)


def create(context, kind, body):
    response = context.request.post(BASE+'/api/v1/manage/'+kind,
        headers={**HEADERS, 'Idempotency-Key': str(uuid4())}, data=body)
    assert response.status == 201
    return response.json()


def fixture(browser, touch=False):
    global _admin_cookies
    context = browser.new_context(viewport={'width': 1280, 'height': 800}, has_touch=touch)
    if _admin_cookies:
        context.add_cookies(_admin_cookies)
    session = context.request.get(BASE+'/api/v1/admin/session')
    assert session.status in (200, 401)
    if session.status == 401:
        assert context.request.post(BASE+'/api/v1/admin/session', headers=HEADERS,
            data={'token': os.environ['POTAMPAD_E2E_ADMIN_TOKEN']}).status == 200
    _admin_cookies = [cookie for cookie in context.cookies()
        if cookie['name'] == 'potampad_admin']
    assert len(_admin_cookies) == 1
    group = create(context, 'groups', {'title': 'Reliability '+uuid4().hex[:8]})
    room = create(context, 'rooms', {'title': 'Target room', 'group_id': group['id'],
        'time_limit_ms': 600000})
    page = context.new_page()
    page.goto(BASE+'/admin')
    button(page, 'Room Groups').click()
    button(page, group['title']).click()
    expect(page.locator('#admin-groups tbody tr')).to_have_count(1)
    return context, page, group, room


def sign_in(page, context):
    global _admin_cookies
    page.get_by_label('Administration token').fill(os.environ['POTAMPAD_E2E_ADMIN_TOKEN'])
    button(page, 'Sign in').click()
    expect(button(page, 'Room Groups')).to_be_visible()
    _admin_cookies = [cookie for cookie in context.cookies() if cookie['name'] == 'potampad_admin']
    assert len(_admin_cookies) == 1


def completed(actions):
    expect(actions.get_by_role('status')).to_contain_text('completed', timeout=15000)


def limit(context, room):
    response = context.request.get(BASE+'/api/v1/manage/rooms/'+room['id'])
    assert response.status == 200
    return response.json()['time_limit_ms']


def wait_held(page, held):
    deadline = time.monotonic()+5
    while not held:
        assert time.monotonic() < deadline, 'delayed request was not intercepted'
        page.wait_for_timeout(10)


def accepted_read_failure(browser):
    for previous_success in (False, True):
        context, page, _, room = fixture(browser)
        try:
            actions = page.get_by_role('region', name='Group actions')
            apply = button(actions, 'Apply group action')
            page.locator('#group-action').select_option('extend')
            actions.get_by_label('Additional minutes').fill('10')
            posts = []
            reads = []
            def posted(response):
                if response.request.method == 'POST' and response.url.endswith('/actions'):
                    posts.append(response.json()['operation_id'])
                elif response.request.method == 'GET' and '/manage/operations/' in response.url and response.status == 200:
                    reads.append(response.json())
            page.on('response', posted)
            if previous_success:
                apply.click(); completed(actions)
                assert limit(context, room) == 1200000
            old_count = len(posts)
            page.route('**/manage/operations/**', lambda route: route.fulfill(status=503, json={}))
            apply.click()
            expect(actions.get_by_role('alert')).to_have_text("Couldn't load the result. Select Refresh operation.")
            expect(apply).to_be_disabled()
            expect(actions.get_by_role('status')).to_contain_text('accepted', ignore_case=True)
            expect(actions.get_by_text('Applied', exact=False)).to_have_count(0)
            expect(button(actions, 'Refresh operation')).to_be_enabled()
            for width in (320, 390, 1280):
                page.set_viewport_size({'width': width, 'height': 800})
                actions.scroll_into_view_if_needed()
                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
                assert actions.evaluate('(element) => element.scrollWidth <= element.clientWidth+1')
                if os.environ.get('SCREENSHOT_DIR'):
                    page.screenshot(path=os.path.join(os.environ['SCREENSHOT_DIR'],
                        f'accepted-{previous_success}-{width}.png'))
            # Enter must use the same pending guard as a click.
            actions.get_by_label('Additional minutes').press('Enter')
            assert len(posts) == old_count+1
            page.unroute('**/manage/operations/**')
            button(actions, 'Refresh operation').click(); completed(actions)
            assert limit(context, room) == (1800000 if previous_success else 1200000)
            assert len(posts) == old_count+1
            expect(apply).to_be_enabled()
            with page.expect_response(lambda response: response.request.method == 'POST' and response.url.endswith('/actions')) as fresh:
                apply.click()
            next_id = fresh.value.json()['operation_id']
            deadline = time.monotonic()+15
            while not any(value['operation_id'] == next_id and value['state'] == 'completed' for value in reads):
                assert time.monotonic() < deadline, 'new accepted operation did not complete through UI polling'
                page.wait_for_timeout(10)
            completed(actions)
            assert limit(context, room) == (2400000 if previous_success else 1800000)
            assert len(set(posts)) == old_count+2
        finally:
            context.close()


def retained_operation(browser):
    for navigation in ('collapse', 'other-group', 'section', 'logout'):
        context, page, group, room = fixture(browser)
        try:
            other = create(context, 'groups', {'title': 'Independent '+uuid4().hex[:8]})
            other_room = create(context, 'rooms', {'title':'Independent room','group_id':other['id'],'time_limit_ms':600000})
            button(page, 'Rooms').click(); button(page, 'Room Groups').click()
            button(page, group['title']).click()
            actions = page.get_by_role('region', name='Group actions')
            page.locator('#group-action').select_option('extend')
            actions.get_by_label('Additional minutes').fill('10')
            posts = []
            reads = []
            page.on('response', lambda response: posts.append(response.json()['operation_id'])
                if response.request.method == 'POST' and response.url.endswith('/actions') else None)
            page.on('request', lambda request: reads.append(urlsplit(request.url).path.rsplit('/',1)[1])
                if request.method == 'GET' and '/manage/operations/' in request.url else None)
            page.route('**/manage/operations/**', lambda route: route.fulfill(status=503, json={}))
            button(actions, 'Apply group action').click()
            expect(actions.get_by_role('alert')).to_be_visible()
            assert len(posts)==1
            accepted = posts[0]
            deadline = time.monotonic()+15
            while limit(context,room) != 1200000:
                assert time.monotonic()<deadline, 'accepted operation was not applied'
                page.wait_for_timeout(10)
            assert limit(context,other_room)==600000
            if navigation == 'collapse':
                button(page, group['title']).click(); button(page, group['title']).click()
            elif navigation == 'other-group':
                button(page, other['title']).click()
                expect(button(actions, 'Apply group action')).to_be_enabled()
                expect(button(actions, 'Refresh operation')).to_have_count(0)
                page.locator('#group-action').select_option('extend')
                actions.get_by_label('Additional minutes').fill('5')
                button(page, group['title']).click()
            elif navigation == 'section':
                button(page, 'Rooms').click(); button(page, 'Room Groups').click()
                button(page, group['title']).click()
            else:
                button(page, 'Sign out').click()
                sign_in(page, context); button(page, 'Room Groups').click()
                button(page, group['title']).click()
                expect(button(actions, 'Refresh operation')).to_have_count(0)
                expect(button(actions, 'Apply group action')).to_be_enabled()
                assert len(posts)==1 and limit(context,room)==1200000
                continue
            expect(button(actions, 'Refresh operation')).to_be_visible()
            expect(button(actions, 'Apply group action')).to_be_disabled()
            expect(page.locator('#group-action')).to_have_value('extend')
            expect(actions.get_by_label('Additional minutes')).to_have_value('10')
            actions.get_by_label('Additional minutes').press('Enter')
            assert len(posts)==1 and limit(context,room)==1200000
            assert reads and set(reads)=={accepted}
            page.unroute('**/manage/operations/**')
            button(actions, 'Refresh operation').click(); completed(actions)
            expect(button(actions, 'Apply group action')).to_be_enabled()
            assert len(posts)==1 and limit(context,room)==1200000 and set(reads)=={accepted}
            if navigation == 'other-group':
                button(page, other['title']).click()
                expect(actions.get_by_label('Additional minutes')).to_have_value('5')
                expect(button(actions,'Apply group action')).to_be_enabled()
                assert limit(context,other_room)==600000
        finally:
            context.close()


def late_accepted_response(browser):
    for logout in (False, True):
        context, page, a, room = fixture(browser)
        try:
            b = create(context, 'groups', {'title': 'Late reply '+uuid4().hex[:8]})
            button(page,'Rooms').click(); button(page,'Room Groups').click(); button(page,a['title']).click()
            actions = page.get_by_role('region',name='Group actions')
            page.locator('#group-action').select_option('extend')
            actions.get_by_label('Additional minutes').fill('10')
            held = []
            errors = []
            posts = []
            page.on('pageerror',lambda error:errors.append(str(error)))
            page.on('request',lambda request:posts.append(1) if request.method=='POST' and request.url.endswith('/actions') else None)
            def accept(route):held.append((route,route.fetch()))
            page.route('**/manage/groups/'+a['id']+'/actions',accept)
            page.route('**/manage/operations/**',lambda route:route.fulfill(status=503,json={}))
            button(actions,'Apply group action').click(); wait_held(page,held)
            route,response = held.pop(); assert response.status==202
            if logout:
                button(page,'Sign out').click()
                # The server already accepted the operation. Settle the held
                # browser route after logout cancels its request.
                route.abort('aborted')
                sign_in(page, context); button(page,'Room Groups').click(); button(page,a['title']).click()
                expect(button(actions,'Refresh operation')).to_have_count(0)
                expect(button(actions,'Apply group action')).to_be_enabled()
            else:
                button(page,b['title']).click()
                with page.expect_response(lambda r:r.request.method=='POST' and r.url.endswith('/actions')):
                    route.fulfill(response=response)
                page.wait_for_timeout(200)
                expect(button(actions,'Refresh operation')).to_have_count(0)
                expect(button(actions,'Apply group action')).to_be_enabled()
                button(page,a['title']).click()
                expect(button(actions,'Refresh operation')).to_be_visible()
                expect(button(actions,'Apply group action')).to_be_disabled()
                page.unroute('**/manage/operations/**')
                button(actions,'Refresh operation').click(); completed(actions)
            deadline=time.monotonic()+15
            while limit(context,room)!=1200000:
                assert time.monotonic()<deadline
                page.wait_for_timeout(10)
            assert posts==[1] and not errors
        finally:
            context.close()



def superseded_operation(browser):
    for old_state, logout in (('completed', False), ('pending', False), ('unavailable', False), ('completed', True)):
        context, page, group, room = fixture(browser)
        try:
            other = create(context, 'groups', {'title': 'Independent '+uuid4().hex[:8]})
            other_room = create(context, 'rooms', {'title': 'Independent room', 'group_id': other['id'], 'time_limit_ms': 600000})
            button(page, 'Rooms').click(); button(page, 'Room Groups').click(); button(page, group['title']).click()
            actions = page.get_by_role('region', name='Group actions')
            apply = button(actions, 'Apply group action')
            posts = []; errors = []
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.on('response', lambda response: posts.append(response.json()['operation_id'])
                if response.request.method == 'POST' and response.url.endswith('/actions') else None)
            page.locator('#group-action').select_option('extend')
            actions.get_by_label('Additional minutes').fill('10')
            apply.click(); completed(actions)
            assert len(posts) == 1 and limit(context, room) == 1200000
            first = posts[0]
            held_post = []; held_old = []; held_new = []; reads = []
            def hold_post(route):
                response = route.fetch(); assert response.status == 202
                held_post.append((route, response))
            page.route('**/manage/groups/'+group['id']+'/actions', hold_post)
            actions.get_by_label('Additional minutes').fill('5')
            apply.click(); wait_held(page, held_post)
            second = held_post[0][1].json()['operation_id']
            assert second != first
            deadline = time.monotonic()+15
            while limit(context, room) != 1500000:
                assert time.monotonic() < deadline, 'second operation was not applied'
                page.wait_for_timeout(10)
            def hold_read(route):
                operation = urlsplit(route.request.url).path.rsplit('/', 1)[1]
                reads.append(operation)
                response = route.fetch()
                if operation == first and not held_old:
                    held_old.append((route, response))
                elif operation == second and not held_new:
                    held_new.append((route, response))
                else:
                    route.fulfill(response=response)
            page.route('**/manage/operations/**', hold_read)
            button(page, group['title']).click(); button(page, group['title']).click(); wait_held(page, held_old)
            held_post[0][0].fulfill(response=held_post[0][1])
            expect(apply).to_be_disabled()
            old_route, old_response = held_old[0]
            if old_state == 'unavailable':
                old_route.fulfill(status=503, json={})
            elif old_state == 'pending':
                value = old_response.json()
                value.update(state='pending', finished_at=None)
                value['counters'].update(pending=1, succeeded=0)
                for item in value['items']: item.update(status='pending', code=None, version=None)
                old_route.fulfill(status=200, json=value)
            else:
                old_route.fulfill(response=old_response)
            wait_held(page, held_new)
            expect(apply).to_be_disabled()
            expect(button(actions, 'Refresh operation')).to_be_disabled()
            expect(actions.get_by_role('alert')).to_have_count(0)
            expect(actions.get_by_text('version 2', exact=False)).to_have_count(0)
            assert reads.count(first) == 1
            if logout:
                button(page, 'Sign out').click()
                held_new[0][0].abort('aborted')
                page.unroute('**/manage/operations/**', hold_read)
                sign_in(page, context); button(page, 'Room Groups').click(); button(page, group['title']).click()
                expect(button(actions, 'Refresh operation')).to_have_count(0)
                expect(apply).to_be_enabled()
            else:
                held_new[0][0].fulfill(response=held_new[0][1])
                completed(actions)
                expect(actions.get_by_text('version 3', exact=False)).to_be_visible()
                expect(apply).to_be_enabled()
                page.unroute('**/manage/operations/**', hold_read)
            button(page, other['title']).click()
            expect(button(actions, 'Refresh operation')).to_have_count(0)
            expect(button(actions, 'Apply group action')).to_be_enabled()
            assert limit(context, other_room) == 600000
            assert limit(context, room) == 1500000 and len(posts) == 2 and not errors
        finally:
            context.close()


def lost_post_response(browser):
    context, page, _, room = fixture(browser)
    try:
        actions = page.get_by_role('region', name='Group actions')
        page.locator('#group-action').select_option('extend')
        actions.get_by_label('Additional minutes').fill('10')
        ids, keys = [], []
        def lose(route):
            keys.append(route.request.headers['idempotency-key'])
            response = route.fetch()
            assert response.status == 202
            ids.append(response.json()['operation_id'])
            if len(ids) == 1: route.abort('failed')
            else: route.fulfill(response=response)
        page.route('**/manage/groups/*/actions', lose)
        button(actions, 'Apply group action').click()
        expect(actions.get_by_role('alert')).to_be_visible()
        button(actions, 'Apply group action').click(); completed(actions)
        assert len(ids) == 2 and ids[0] == ids[1] and keys[0] == keys[1]
        assert limit(context, room) == 1200000
    finally:
        context.close()


def delayed_rooms(browser):
    for outcome in ('success', 'failure', 'switch'):
        context, page, group, room = fixture(browser)
        try:
            other = create(context, 'groups', {'title': 'Other '+uuid4().hex[:8]})
            create(context, 'rooms', {'group_id': other['id'], 'title': 'Other room'})
            # Load the new group's button before exercising the old group's request.
            page.reload(); button(page, 'Room Groups').click(); button(page, group['title']).click()
            search = page.get_by_label('Search room alias', exact=True)
            search.fill(room['alias'])
            button(page.locator('#admin-groups .search').last, 'Search').click()
            expect(page.locator('#admin-groups tbody tr')).to_have_count(1)
            held = []
            intercepted = []
            def hold(route):
                if 'sort=activity' in route.request.url and not intercepted:
                    intercepted.append(True)
                    response = route.fetch()
                    held.append((route, response))
                else: route.continue_()
            pattern = '**/manage/**/rooms?*'
            page.route(pattern, hold)
            activity = page.get_by_role('button', name='Activity', exact=False)
            activity.click(); wait_held(page, held)
            actions = page.get_by_role('region', name='Group actions')
            button(actions, 'Apply group action').click(); completed(actions)
            if outcome == 'switch':
                button(page, other['title']).click()
                expect(page.locator('#admin-groups tbody tr')).to_contain_text('Other room')
            scroll = page.locator('.admin-layout')
            before = scroll.evaluate('(element) => element.scrollTop')
            page.evaluate('window.__focusBefore = document.activeElement')
            route, response = held.pop()
            if outcome == 'failure': route.fulfill(status=503, json={})
            else: route.fulfill(response=response)
            page.evaluate('() => new Promise(requestAnimationFrame)')
            rows = page.locator('#admin-groups tbody tr')
            if outcome == 'switch':
                expect(rows).to_contain_text('Other room')
                expect(page.get_by_role('heading', name='Rooms in '+other['title'])).to_be_visible()
            else:
                expect(rows).to_contain_text('closed')
                expect(button(rows, 'End Room')).to_have_count(0)
                expect(search).to_have_value(room['alias'])
                assert context.request.get(BASE+'/api/v1/manage/groups/'+group['id']+'/summary').json()['statuses']['closed'] == 1
            assert page.evaluate('document.activeElement === window.__focusBefore')
            assert abs(scroll.evaluate('(element) => element.scrollTop')-before) < 3
            page.unroute(pattern, hold)
        finally:
            context.close()


def metadata_dismissal(browser):
    context, admin, _, room = fixture(browser)
    try:
        response = context.request.post(BASE+'/api/v1/manage/rooms/'+room['id']+'/reviewer-links', headers=HEADERS)
        assert response.status == 201
        url = response.json()['reviewer_url']
        reviewer = browser.new_context(viewport={'width': 390, 'height': 800})
        try:
            page = reviewer.new_page(); page.goto(BASE+url if url.startswith('/') else url)
            button(page, 'Enter live room').click()
            page.get_by_label('Display name', exact=True).fill('Reviewer')
            button(page, 'Join room').click()
            info = page.get_by_label('Task information', exact=True)
            card = page.locator('.metadata-popover')
            saved = page.locator('.room-feedback').get_by_text('Saved', exact=True)
            patches = []
            page.on('request', lambda request: patches.append(request)
                if request.method == 'PATCH' and request.url.endswith('/metadata') else None)
            for status, field, previous in ((503, 'Notes', 'Title'), (409, 'Title', 'Notes')):
                info.click(); button(card, 'Edit '+previous.lower()).click()
                card.get_by_label(previous, exact=True).fill('Saved '+uuid4().hex[:8])
                button(card, 'Save changes').click(); expect(saved).to_be_visible()
                button(card, 'Edit '+field.lower()).click()
                expect(card.get_by_label(field, exact=True)).to_be_visible()
                # Permit the toast's exit animation, never its two-second expiry.
                expect(saved).to_have_count(0, timeout=750)
                draft = 'Retained '+uuid4().hex[:8]
                card.get_by_label(field, exact=True).fill(draft)
                def fail(route):
                    if route.request.method == 'PATCH':
                        route.fulfill(status=status, json={'error': {'code': 'version_conflict' if status == 409 else 'unavailable'}})
                    else: route.continue_()
                page.route('**/metadata', fail)
                count = len(patches)
                info.click()
                expect(card).to_be_visible()
                expect(card.get_by_label(field, exact=True)).to_have_value(draft)
                retry = button(card, 'Retry my draft' if status == 409 else 'Retry')
                expect(retry).to_be_visible()
                expect(saved).to_have_count(0)
                assert len(patches) == count+1
                if os.environ.get('SCREENSHOT_DIR'):
                    page.screenshot(path=os.path.join(os.environ['SCREENSHOT_DIR'],
                        f'metadata-{status}.png'))
                page.unroute('**/metadata', fail)
                retry.click(); expect(saved).to_be_visible()
                expect(button(card, 'Edit '+field.lower())).to_contain_text(draft)
                # Cancel remains a non-writing action, including focusout.
                button(card, 'Edit '+field.lower()).click()
                card.get_by_label(field, exact=True).fill('Discarded')
                count = len(patches)
                button(card, 'Cancel changes').click()
                expect(button(card, 'Edit '+field.lower())).to_contain_text(draft)
                assert len(patches) == count
                info.click(); expect(card).to_be_hidden()

            # Clearing stale Saved must not erase a separate clipboard notice.
            page.evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{}}})")
            button(page, 'Room actions').click(); button(page, 'Copy link').click()
            copied = page.locator('.room-feedback').get_by_text('Participant link copied.', exact=True)
            expect(copied).to_be_visible()
            info.click(); button(card, 'Edit title').click()
            expect(card.get_by_label('Title', exact=True)).to_be_visible()
            expect(copied).to_be_visible()
            button(card, 'Cancel changes').click()

            # A field switch while a real PATCH response is held waits for it.
            held = []
            def hold_patch(route):
                if route.request.method == 'PATCH':
                    held.append((route, route.fetch()))
                else: route.continue_()
            page.route('**/metadata', hold_patch)
            button(card, 'Edit title').click()
            changed = 'Delayed '+uuid4().hex[:8]
            card.get_by_label('Title', exact=True).fill(changed)
            count = len(patches)
            button(card, 'Edit notes').click(); wait_held(page, held)
            route, response = held.pop(); route.fulfill(response=response)
            expect(card.get_by_label('Notes', exact=True)).to_be_focused()
            expect(button(card, 'Edit title')).to_contain_text(changed)
            expect(saved).to_have_count(0, timeout=750)
            assert len(patches) == count+1
            page.unroute('**/metadata', hold_patch)
            card.get_by_label('Notes', exact=True).fill('Saved with checkmark')
            button(card, 'Save changes').click(); expect(saved).to_be_visible()
            assert len(patches) == count+2
        finally:
            reviewer.close()
    finally:
        context.close()


def layouts(browser):
    context, page, _, _ = fixture(browser, touch=True)
    try:
        summary = page.locator('#admin-groups .admin-note').filter(has_text=re.compile(r'^1 room'))
        expect(summary).to_contain_text(re.compile(r'^1 room(?:\s|$)'))
        page.set_viewport_size({'width': 320, 'height': 800})
        expect(page.get_by_label('Search room alias', exact=True)).to_have_attribute('placeholder', 'Room alias')
        expect(page.get_by_text('Swipe or scroll to see room actions.', exact=True)).to_be_visible()
        table = page.get_by_role('region', name='Rooms table', exact=True)
        table.scroll_into_view_if_needed()
        manage = button(table, 'Manage room')
        page.get_by_role('button', name='Title / alias', exact=False).focus()
        for _ in range(16):
            page.keyboard.press('Tab')
            if manage.evaluate('(node) => node === document.activeElement'): break
        assert manage.evaluate('(node) => node === document.activeElement'), 'room action unreachable with Tab'
        assert table.evaluate('(node) => node.scrollLeft') > 0
        manage.press('Enter')
        touch_dialog = page.get_by_role('dialog', name='Manage room', exact=True)
        expect(touch_dialog).to_be_visible(); button(touch_dialog, 'Close').click()
        rect = manage.bounding_box()
        assert 0 <= rect['x'] and rect['x']+rect['width'] <= 321
        page.touchscreen.tap(rect['x']+rect['width']/2, rect['y']+rect['height']/2)
        expect(touch_dialog).to_be_visible(); button(touch_dialog, 'Close').click()
        if os.environ.get('SCREENSHOT_DIR'):
            page.screenshot(path=os.path.join(os.environ['SCREENSHOT_DIR'], 'room-table-320.png'))
        button(page, 'Manage room').click()
        dialog = page.get_by_role('dialog', name='Manage room', exact=True)
        dialog.get_by_label('Change window', exact=True).check()
        for width in (320, 390, 1280):
            page.set_viewport_size({'width': width, 'height': 800})
            window_label = dialog.get_by_label('Change window', exact=True).evaluate(
                '(element) => element.closest("label").getBoundingClientRect().bottom')
            begin_label = dialog.get_by_label('Window begins', exact=True).evaluate(
                '(element) => element.closest("label").getBoundingClientRect().top')
            assert begin_label-window_label >= 8
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
            if os.environ.get('SCREENSHOT_DIR'):
                page.screenshot(path=os.path.join(os.environ['SCREENSHOT_DIR'], f'window-{width}.png'))
        button(dialog, 'Close').click()
        actions = page.get_by_role('region', name='Group actions')
        button(actions, 'Apply group action').click(); completed(actions)
        expect(summary).to_contain_text('Closed: 1')
        expect(summary).to_contain_text('Ended by administrator: 1')
        for width in (320, 390, 1280):
            page.set_viewport_size({'width': width, 'height': 800})
            summary.scroll_into_view_if_needed()
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
            if os.environ.get('SCREENSHOT_DIR'):
                page.screenshot(path=os.path.join(os.environ['SCREENSHOT_DIR'], f'summary-{width}.png'))
    finally:
        context.close()


def copy_feedback(browser):
    context, page, _, _ = fixture(browser)
    try:
        page.evaluate("Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{}}})")
        row = page.locator('#admin-groups tbody tr').first
        for width in (320, 390, 1280):
            page.set_viewport_size({'width': width, 'height': 800})
            button(row, 'Copy link').scroll_into_view_if_needed()
            before = row.bounding_box()
            button(row, 'Copy link').click()
            toast = page.get_by_role('status').filter(has_text='Participant link copied.')
            expect(toast).to_be_visible()
            assert toast.evaluate('(node) => getComputedStyle(node).position') == 'fixed'
            after = row.bounding_box()
            assert abs(before['height']-after['height']) < 1
            rect = toast.bounding_box()
            assert rect['x'] >= 0 and rect['x']+rect['width'] <= width
            assert 0 <= 800-rect['y']-rect['height'] <= 24
            page.wait_for_timeout(1700)
            button(row, 'Copy reviewer link').click()
            expect(toast).to_have_count(0)
            toast = page.get_by_role('status').filter(has_text='Reviewer link copied.')
            expect(toast).to_be_visible()
            page.wait_for_timeout(1500)
            expect(toast).to_be_visible()  # A previous copy must not clear this one.
            expect(toast).to_have_count(0, timeout=2500)
    finally:
        context.close()


def reviewer_identity(browser):
    for remembered in (False, True):
        context, page, _, room = fixture(browser)
        try:
            page.evaluate("localStorage.removeItem('potampad.last-display-name')")
            if remembered:
                page.evaluate("localStorage.setItem('potampad.last-display-name','Mira')")
            issued = context.request.post(BASE+'/api/v1/manage/rooms/'+room['id']+'/reviewer-links', headers=HEADERS)
            assert issued.status == 201
            url = issued.json()['reviewer_url']
            delegate = context.request.post(BASE+'/api/v1/admin/rooms/'+room['id']+'/review', headers=HEADERS)
            assert delegate.status == 201
            page.goto(BASE+room['room_url'])
            expect(page.locator('.review-role')).to_have_text('Review only')
            expect(page.get_by_label('Code editor')).to_have_attribute('contenteditable', 'false')
            page.goto(BASE+url if url.startswith('/') else url)
            button(page, 'Enter live room').click()
            if not remembered:
                page.get_by_label('Display name', exact=True).fill('Mira')
                button(page, 'Join room').click()
            expect(page.locator('.review-role')).to_have_text('Reviewer')
            expect(button(page, 'Change display name: Mira')).to_be_visible()
            session = context.request.get(BASE+'/api/v1/rooms/'+room['alias']+'/session').json()
            assert session['role'] == 'reviewer' and session['display_name'] == 'Mira'
            assert session['rights']['can_close'] is True
            button(page, 'Room actions').click()
            expect(button(page, 'End room')).to_be_visible()
        finally:
            context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--case', choices=('all', 'actions', 'retention', 'late', 'replacement', 'refresh', 'metadata', 'layout', 'copy', 'identity'), default='all')
    selected = parser.parse_args().case
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        try:
            for name, run in (('actions', accepted_read_failure), ('actions', lost_post_response), ('retention', retained_operation), ('late', late_accepted_response), ('replacement', superseded_operation),
                              ('refresh', delayed_rooms), ('metadata', metadata_dismissal), ('layout', layouts), ('copy', copy_feedback), ('identity', reviewer_identity)):
                if selected in ('all', name):
                    run(browser)
                    print(run.__name__+' PASS', flush=True)
        finally:
            browser.close()
