"""Measure history UI on a fixed revision count and document size."""
import json
from datetime import datetime, timedelta, timezone
from time import monotonic
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from stand_profile import require_embedded
from editor_perf import stats
from history_run import open_room
from river import need, replay


def measure(browser, base):
    reviewer, participant, endpoint, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        rows = history.locator(".history-event")
        editor = participant.get_by_label("Code editor")
        live = reviewer.get_by_label("Code editor")
        historical = reviewer.get_by_label("Historical code")
        button = lambda name: history.get_by_role("button", name=name, exact=True)
        n = 120
        # The API creates real revisions. Stretch only the chart response to
        # exercise an hour-long axis and 60 buckets without waiting an hour.
        end = datetime.now(timezone.utc).replace(microsecond=0)
        start_at = end - timedelta(hours=1)

        def stamp(seconds):
            return (start_at + timedelta(seconds=seconds)).isoformat()

        chart_calls = []

        def hour_chart(route):
            response = route.fetch()
            assert response.ok, f"Analytics HTTP {response.status}"
            data = response.json()
            if data["size"]:
                count = max(point["revision"] for point in data["size"])
                data["range_start_at"], data["range_end_at"] = stamp(0), stamp(3600)
                data["edits"] = [dict(started_at=stamp(i * 60), ended_at=stamp((i + 1) * 60),
                                      added=min(2, max(0, count - i * 2)) if i < 59 else max(0, count - i * 2), deleted=0)
                                 for i in range(60)]
                chart_calls.append(count)
                for point in data["size"]:
                    point["at"] = stamp(min(3600, point["revision"] * 30))
            route.fulfill(response=response, json=data)

        def hour_playback(route):
            response = route.fetch()
            assert response.ok, f"Playback HTTP {response.status}"
            data = response.json()
            for revision in data["revisions"]:
                revision["recorded_at"] = stamp(revision["revision"] * 30)
            route.fulfill(response=response, json=data)

        reviewer.route("**/history/analytics?*", hour_chart)
        reviewer.route("**/history/revisions?*", hour_playback)
        editor.press_sequentially("x" * n)
        expect(live).to_have_text("x" * n, timeout=15000)
        button("Refresh").click()
        expect(button("Refresh")).to_be_enabled()
        history.get_by_role("slider", name="History detail").press("End")
        expect(rows.first).to_contain_text(f"Revision {n} ")
        expect(rows).to_have_count(50)
        timeline = reviewer.get_by_role("region", name="History timeline")
        expect(timeline).to_have_attribute("data-last-revision", str(n))
        assert n in chart_calls, "One-hour chart fixture was never served"
        metrics = {name: [] for name in ("open", "revision", "diff", "playback", "live", "refresh")}
        requests = []
        def observe(request):
            url = urlsplit(request.url)
            query = parse_qs(url.query)
            if url.path.endswith("/history/list") and query.get("detail") == ["revisions"] and not query.get("kind"):
                requests.append(1)
        reviewer.on("request", observe)
        for step in range(5):
            button("Hide history").click()
            start = monotonic()
            reviewer.get_by_role("button", name="History", exact=True).click()
            expect(rows.first).to_be_visible()
            metrics["open"].append((monotonic() - start) * 1000)
            history.get_by_role("slider", name="History detail").press("End")
            expect(rows.first).to_contain_text(f"Revision {n} ")
            expect(rows).to_have_count(50)
            start = monotonic()
            rows.nth(1).click()
            expect(historical).to_have_text("x" * (n - 1))
            metrics["revision"].append((monotonic() - start) * 1000)
            start = monotonic()
            button("Diff").click()
            diff = history.get_by_role("region", name="Revision diff")
            diff.get_by_label("From").fill(str(n - 2))
            diff.get_by_role("button", name="Compare", exact=True).click()
            expect(diff.locator("pre .insert")).to_have_text("x")
            metrics["diff"].append((monotonic() - start) * 1000)
            if button("Diff").get_attribute("aria-pressed") == "true":
                button("Diff").click()
            history.get_by_label("Playback speed").select_option("4")
            start = monotonic()
            expect(button("Play")).to_be_visible()
            button("Play").click()
            expect(historical).to_have_text("x" * n)
            metrics["playback"].append((monotonic() - start) * 1000)
            start = monotonic()
            button("Live").click()
            expect(live).to_have_text("x" * n)
            metrics["live"].append((monotonic() - start) * 1000)
            requests.clear()
            start = monotonic()
            editor.press("x")
            n += 1
            expect(rows.first).to_contain_text(f"Revision {n} ", timeout=8000)
            expect(rows).to_have_count(50)
            expect(timeline).to_have_attribute("data-last-revision", str(n))
            assert n in chart_calls, "Stale chart fixture"
            assert len(requests) == 1, "History list request count changed"
            metrics["refresh"].append((monotonic() - start) * 1000)
        archive = reviewer.request.get(endpoint + "/history/export").json()
        assert replay(archive) == "x" * n
        assert archive["final_document"]["revision"] == n
        return {"scenario": "history/120-revisions", "n": 5, "warmup": 0, "correct": True,
                "revision": n, "document_bytes": n, "history_range": "synthetic hour chart and playback times; real revision history",
                "metrics": {name: {"unit": "ms", "samples": values, **stats(values)} for name, values in metrics.items()}}
    finally:
        reviewer.context.close()
        participant.context.close()


if __name__ == "__main__":
    base = need("BASE_URL").rstrip("/")
    require_embedded(base)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        print(json.dumps(measure(browser, base)), flush=True)
        browser.close()
