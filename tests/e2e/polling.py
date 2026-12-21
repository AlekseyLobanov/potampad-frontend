"""Exercise presence over HTTP alone and alongside a WebSocket author."""
import os
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

from execution import configure, observed_delivery


def create_room(page, base):
    alias = "polling-" + uuid4().hex[:15]
    created = page.request.post(
        f"{base}/api/v1/rooms",
        data={"alias": alias, "display_name": "Alex"},
        headers={"Origin": base, "X-PotamPad-CSRF": "1"},
    )
    assert created.status == 201
    return alias


def track_presence(page, endpoint):
    posts = []
    sync_errors = []
    streams = []

    def record(response):
        if response.url == endpoint + "/presence" and response.request.method == "POST":
            posts.append(("update", response.status, response.request.post_data_json["client_id"]))
        elif response.url == endpoint + "/presence/polling":
            posts.append(("registration", response.status, response.request.post_data_json["client_id"]))
        elif response.url.startswith(endpoint + "/sync?") and not response.ok:
            sync_errors.append(response.status)
        if response.url.startswith(endpoint + "/events?") and response.ok:
            streams.append("sse")

    page.on("response", record)
    return posts, sync_errors, streams


def first_update(page, endpoint):
    return page.expect_response(
        lambda response: response.url == endpoint + "/presence"
        and response.request.method == "POST",
        timeout=12000,
    )


def assert_posts(trace):
    posts, sync_errors, streams = trace
    updates = {client_id for operation, status, client_id in posts
               if operation == "update" and status == 204}
    registrations = {client_id for operation, status, client_id in posts
                     if operation == "registration" and status == 200}
    assert updates and updates == registrations
    assert all(status == {"registration": 200, "update": 204}[operation]
               for operation, status, _ in posts)
    assert not sync_errors
    assert not streams
    return updates


def roster(page, endpoint, names, count):
    response = page.request.get(endpoint + "/presence")
    assert response.status == 200
    snapshot = response.json()
    clients = snapshot["clients"]
    assert snapshot["participant_count"] == count
    assert len(clients) == len(names)
    assert sorted(entry["display_name"] for entry in clients) == sorted(names)
    ids = {entry["client"]["client_id"] for entry in clients}
    assert len(ids) == len(names)
    return ids


def join(page, base, alias):
    page.goto(f"{base}/r/{alias}")
    page.get_by_label("Display name").fill("Sam")
    page.get_by_role("button", name="Join room", exact=True).click()


def test_http_peers(browser, base):
    owner_context = browser.new_context()
    owner = owner_context.new_page()
    guest = browser.new_page()
    alias = create_room(owner, base)
    endpoint = f"{base}/api/v1/rooms/{alias}"
    configure(owner, "http", set())
    configure(guest, "http", set())
    owner_trace = track_presence(owner, endpoint)
    guest_trace = track_presence(guest, endpoint)
    with first_update(owner, endpoint) as owner_update:
        owner.goto(f"{base}/r/{alias}")
    assert owner_update.value.status == 204, "Alex's HTTP presence update was rejected"

    with first_update(guest, endpoint) as guest_update:
        join(guest, base, alias)
    assert guest_update.value.status == 204, "Sam's HTTP presence update was rejected"
    expect(owner.get_by_text("2 online", exact=True)).to_be_visible(timeout=5000)
    expect(guest.get_by_text("2 online", exact=True)).to_be_visible(timeout=5000)
    owner.get_by_label("Code editor").fill("python")
    expect(guest.get_by_label("Code editor")).to_have_text("python")
    guest.get_by_label("Code editor").press("End")
    guest.get_by_label("Code editor").press("!")
    expect(owner.get_by_label("Code editor")).to_have_text("python!")
    expect(owner.locator('.remote-caret[data-label="Sam"]')).to_be_visible(timeout=5000)
    expect(guest.locator('.remote-caret[data-label="Alex"]')).to_be_visible(timeout=5000)
    owner_ids, guest_ids = assert_posts(owner_trace), assert_posts(guest_trace)
    assert owner_ids.isdisjoint(guest_ids)
    assert roster(owner, endpoint, ["Alex", "Sam"], 2) == owner_ids | guest_ids
    guest.close()
    settings = owner.request.get(endpoint + "/settings")
    assert settings.ok
    ttl_ms = settings.json()["presence"]["ttl_ms"]
    expect(owner.get_by_text("1 online", exact=True)).to_be_visible(timeout=ttl_ms + 5000)
    assert roster(owner, endpoint, ["Alex"], 1) == owner_ids
    expect(owner.locator('.remote-caret[data-label="Sam"]')).to_have_count(0)
    second_tab = owner_context.new_page()
    configure(second_tab, "http", set())
    second_trace = track_presence(second_tab, endpoint)
    with first_update(second_tab, endpoint) as second_update:
        second_tab.goto(f"{base}/r/{alias}")
    assert second_update.value.status == 204
    assert roster(owner, endpoint, ["Alex", "Alex"], 1) == (
        assert_posts(owner_trace) | assert_posts(second_trace)
    )

    owner_context.close()
    print("HTTP peers, cursors, same-session tabs and expiry OK", flush=True)


def test_polling_observer(browser, base):
    reviewer = browser.new_page()
    participant = browser.new_page()
    alias = create_room(reviewer, base)
    endpoint = f"{base}/api/v1/rooms/{alias}"
    configure(reviewer, "http", set())
    trace = track_presence(reviewer, endpoint)
    with first_update(reviewer, endpoint) as update:
        reviewer.goto(f"{base}/r/{alias}")
    assert update.value.status == 204, f"HTTP observer POST presence returned {update.value.status}"
    reviewer.get_by_role("button", name="Room actions").click()
    execution = reviewer.get_by_role("switch", name="Code execution")
    execution.press("Space")
    expect(execution).to_be_checked()
    execution.press("Escape")

    stale = reviewer.request.get(endpoint + "/presence")
    assert stale.ok and stale.json()["participant_count"] == 1
    reviewer.evaluate("window.dispatchEvent(new Event('offline'))")
    expect(reviewer.get_by_text("Reconnecting", exact=True)).to_be_visible()

    observed = set()
    configure(participant, "ws", observed)
    join(participant, base, alias)
    run = participant.get_by_role("button", name="Run", exact=True)
    expect(run).to_be_enabled(timeout=15000)
    assert assert_posts(trace) < roster(reviewer, endpoint, ["Alex", "Sam"], 2)

    participant.get_by_label("Code editor").fill("print('polling observer')")
    run.click()
    expect(participant.get_by_label("Standard output")).to_have_text(
        "polling observer", timeout=25000
    )

    # Hold the editor's one-off snapshot from durable catch-up while a current
    # snapshot from the selected polling connection updates the roster.
    held = []

    def hold_first_snapshot(route):
        if route.request.method != "GET" or held:
            route.continue_()
        else:
            held.append(route)

    reviewer.route("**/api/v1/rooms/*/presence", hold_first_snapshot)
    reviewer.evaluate("window.dispatchEvent(new Event('online'))")
    expect(reviewer.get_by_text("2 online", exact=True)).to_be_visible(timeout=5000)
    assert len(held) == 1
    assert_posts(trace)
    roster(reviewer, endpoint, ["Alex", "Sam"], 2)
    reviewer.evaluate("""() => {
        window.pollingRosterDropped = false;
        const observer = new MutationObserver(() => {
            if (document.body.innerText.includes('1 online')) window.pollingRosterDropped = true;
        });
        observer.observe(document.body, {subtree: true, childList: true, characterData: true});
    }""")
    held[0].fulfill(json=stale.json())
    reviewer.wait_for_timeout(250)
    assert not reviewer.evaluate("window.pollingRosterDropped"), "a delayed pre-connection snapshot overwrote the current roster"
    expect(reviewer.get_by_label("Standard output")).to_have_text(
        "polling observer", timeout=25000
    )
    expect(reviewer.get_by_label("Code editor")).to_have_text("print('polling observer')")
    expect(reviewer.locator(".run-author")).to_have_text("Sam")
    observed_delivery(reviewer, "http", set())
    assert "ws" in observed
    assert_posts(trace)
    roster(reviewer, endpoint, ["Alex", "Sam"], 2)
    print("HTTP observer and WS author OK", flush=True)


if __name__ == "__main__":
    base = os.environ["BASE_URL"].rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        test_polling_observer(browser, base)
        test_http_peers(browser, base)
        browser.close()
