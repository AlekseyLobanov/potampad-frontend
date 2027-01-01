"""Settings validation and context markers on a disposable local instance.

BASE_URL and POTAMPAD_E2E_ADMIN_TOKEN are required. The server must initially
have context tracking and verification disabled, with no verification secret.
"""
import os
import re
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

BASE = os.environ['BASE_URL'].rstrip('/')
TOKEN = os.environ['POTAMPAD_E2E_ADMIN_TOKEN']


def api(page, path, body=None):
    return page.evaluate('''async ({path, body}) => {
      const response = await fetch(path, body === null ? {} : {
        method:'POST', headers:{'Content-Type':'application/json','X-PotamPad-CSRF':'1'},
        referrerPolicy:'strict-origin', body:JSON.stringify(body)
      });
      if (!response.ok) throw new Error('API failed: ' + response.status);
      return response.json();
    }''', {'path':path, 'body':body})


def visibility(page, hidden):
    page.evaluate('''hidden => {
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'});
      Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>!hidden});
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event(hidden?'blur':'focus'));
    }''', hidden)


def candidate(browser, alias, expected):
    page = browser.new_context().new_page()
    page.goto(f'{BASE}/r/{alias}')
    page.get_by_label('Display name').fill('Candidate')
    with page.expect_response(lambda response: response.url.endswith('/clients') and response.request.method == 'POST') as registered:
        page.get_by_role('button', name='Join room', exact=True).click()
    assert registered.value.json().get('report_context', False) is expected
    expect(page.get_by_text('Synced', exact=True)).to_be_visible(timeout=15000)
    return page


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    admin = browser.new_context(viewport={'width':1360,'height':1000}).new_page()
    admin.goto(BASE + '/admin')
    admin.get_by_label('Administration token').fill(TOKEN)
    admin.get_by_role('button',name='Sign in',exact=True).click()
    admin.get_by_role('navigation',name='Administration',exact=True).get_by_role('button',name='Settings',exact=True).click()
    nav = admin.get_by_role('navigation',name='Settings sections')
    expect(nav.get_by_role('button')).to_have_count(5)
    metrics = admin.get_by_role('region', name='Metrics configuration')
    expect(metrics).to_contain_text('Configured on the server. Restart required to apply changes.')
    expect(metrics.locator('input, select, button')).to_have_count(0)
    save = admin.get_by_role('button',name=re.compile(r'^Save (changes|settings)'))
    nav.get_by_role('button',name='History and analytics',exact=True).click()
    expect(admin.get_by_label('Track tab visibility and connection loss',exact=True)).not_to_be_checked()
    nav.get_by_role('button',name='Protection',exact=True).click()
    verification = admin.get_by_label('Require verification to create rooms',exact=True)
    expect(verification).not_to_be_checked()
    expect(admin.get_by_label('Require verification to export history',exact=True)).not_to_be_checked()
    if admin.evaluate('isSecureContext'):
        verification.check()
        with admin.expect_response(lambda response: response.url.endswith('/admin/settings') and response.request.method == 'PATCH') as rejected:
            save.click()
        assert rejected.value.status == 400
        expect(admin.get_by_role('alert')).to_contain_text('secret_file')
        expect(verification).to_have_attribute('aria-invalid','true')
        expect(verification).to_be_checked()
        expect(verification).to_be_focused()
        if os.environ.get('SCREENSHOT_DIR'):
            admin.screenshot(path=os.environ['SCREENSHOT_DIR']+'/verification-error.png',full_page=True)
        verification.uncheck()
    else:
        export_verification = admin.get_by_label('Require verification to export history', exact=True)
        for control in (verification, export_verification):
            expect(control).to_be_disabled()
            expect(control).not_to_be_checked()
        expect(admin.get_by_text('Proof-of-work verification requires HTTPS', exact=False)).to_have_count(2)
        headers = {'Origin': BASE, 'X-PotamPad-CSRF': '1'}
        current = admin.request.get(BASE + '/api/v1/admin/settings').json()
        rejected = admin.request.patch(BASE + '/api/v1/admin/settings', headers=headers, data={
            'expected_version': current['version'],
            'overrides': {'protection.pow.create_enabled': True, 'protection.pow.export_enabled': True},
        })
        assert rejected.status == 400
        issues = rejected.json()['error']['details']['issues']
        assert {issue['field'] for issue in issues} == {'protection.pow.create_enabled', 'protection.pow.export_enabled'}
        assert all('HTTPS' in issue['message'] for issue in issues)
        assert admin.request.get(BASE + '/api/v1/admin/settings').json()['version'] == current['version']
        if os.environ.get('SCREENSHOT_DIR'):
            admin.screenshot(path=os.environ['SCREENSHOT_DIR']+'/verification-unavailable-http.png',full_page=True)
    admin.get_by_text('Additional settings',exact=False).first.click()
    burst = admin.get_by_label('Admin login: burst requests',exact=True)
    burst.fill('0')
    nav.get_by_role('button',name='Rooms',exact=True).click()
    save.click()
    expect(burst).to_be_visible()
    expect(burst).to_be_focused()
    expect(burst).to_have_attribute('aria-invalid','true')
    expect(admin.get_by_role('alert')).to_contain_text('between 1 and 100000')
    expect(admin.get_by_role('table').get_by_role('row')).to_have_count(12)
    burst.fill('11')
    save.click()
    expect(save).to_be_disabled()
    nav.get_by_role('button',name='History and analytics',exact=True).click()
    tracking = admin.get_by_label('Track tab visibility and connection loss',exact=True)
    expect(tracking).not_to_be_checked()
    reviewer = browser.new_context(viewport={'width':1582,'height':900},timezone_id='UTC',locale='en-GB').new_page()
    reviewer.goto(BASE)
    old_alias = 'before-tracking-' + uuid4().hex[:12]
    api(reviewer, '/api/v1/rooms', {'alias':old_alias,'display_name':'Reviewer'})
    tracking.check()
    save.click()
    expect(save).to_be_disabled()
    candidate(browser, old_alias, False).close()
    alias = 'with-tracking-' + uuid4().hex[:12]
    api(reviewer, '/api/v1/rooms', {'alias':alias,'display_name':'Reviewer'})
    reviewer.goto(BASE + '/r/' + alias)
    participant = candidate(browser, alias, True)
    history = reviewer.get_by_role('complementary',name='Room history')
    if not history.is_visible():
        reviewer.get_by_role('button',name='History',exact=True).click()
    history.get_by_role('button',name='Context',exact=True).click()
    timeline = reviewer.get_by_role('region',name='History timeline')
    visibility(participant, True)
    expect(history.get_by_text('Page hidden',exact=True)).to_be_visible(timeout=10000)
    expect(timeline.locator('button.context')).to_have_count(2)
    visibility(participant, False)
    participant.wait_for_timeout(2000)
    participant.context.set_offline(True)
    expect(history.get_by_text('Room connection lost',exact=True)).to_be_visible(timeout=12000)
    expect(timeline.locator('button.context')).to_have_count(3)
    participant.context.set_offline(False)
    expect(participant.get_by_text('Synced',exact=True)).to_be_visible(timeout=15000)
    participant.wait_for_timeout(2000)
    intervals = api(reviewer, f'/api/v1/rooms/{alias}/history/review')['intervals']
    assert len(intervals) == 3 and all(interval['finished'] for interval in intervals)
    expect(timeline.locator('button.context')).to_have_count(3)
    if os.environ.get('SCREENSHOT_DIR'):
        reviewer.screenshot(path=os.environ['SCREENSHOT_DIR']+'/context-without-edits.png')
    # Undo the test override and preserve a clean room-default setting for UI review.
    admin.locator('.setting').filter(has=tracking).get_by_role('button',name='Use configuration',exact=True).click()
    save.click()
    expect(save).to_be_disabled()
    nav.get_by_role('button',name='Protection',exact=True).click()
    admin.get_by_text('Additional settings',exact=False).first.click()
    burst = admin.get_by_label('Admin login: burst requests',exact=True)
    burst.locator('..').get_by_role('button',name='Use configuration',exact=True).click()
    save.click()
    expect(save).to_be_disabled()
    # Real Svelte rendering with an analytics-only long-range fixture.
    axis_alias = 'long-axis-' + uuid4().hex[:12]
    api(reviewer, '/api/v1/rooms', {'alias':axis_alias,'display_name':'Reviewer'})
    def long_range(route):
        response = route.fetch()
        data = response.json()
        data.update(range_start_at='2026-12-23T11:16:00Z',range_end_at='2026-12-23T14:10:00Z',
                    edits=[{'started_at':'2026-12-23T14:09:00Z','ended_at':'2026-12-23T14:10:00Z','added':20,'deleted':0}],
                    size=[{'at':'2026-12-23T14:10:00Z','revision':1,'char_count':20}])
        route.fulfill(response=response,json=data)
    reviewer.route('**/history/analytics?*',long_range)
    reviewer.goto(BASE + '/r/' + axis_alias)
    expect(reviewer.get_by_text('Synced',exact=True)).to_be_visible(timeout=15000)
    reviewer.get_by_label('Code editor').fill('axis fixture')
    history = reviewer.get_by_role('complementary',name='Room history')
    if not history.is_visible():
        reviewer.get_by_role('button',name='History',exact=True).click()
    timeline = reviewer.get_by_role('region',name='History timeline')
    expect(timeline).to_have_attribute('data-last-revision','1',timeout=15000)
    expect(timeline.locator('.axis button.internal time').last).to_have_text('13:56')
    if os.environ.get('SCREENSHOT_DIR'):
        timeline.screenshot(path=os.environ['SCREENSHOT_DIR']+'/axis-174min-fixed.png')
    for width in (600, 360):
        reviewer.set_viewport_size({'width':width,'height':900})
        reviewer.wait_for_timeout(200)
        boxes = timeline.locator('.axis time').evaluate_all('nodes => nodes.map(n => {const r=n.getBoundingClientRect();return {left:r.left,right:r.right}})')
        assert all(boxes[i]['right'] <= boxes[i+1]['left'] for i in range(len(boxes)-1)), boxes
    browser.close()
print('Settings validation, navigation, room policy and context without edits and responsive timeline axis: PASS')
