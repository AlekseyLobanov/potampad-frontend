"""Measure history UI on a fixed revision count and document size."""
import argparse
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
                "revision": n, "document_bytes": n, "verified_iterations": 5, "history_range": "synthetic hour chart and playback times; real revision history",
                "metrics": {name: {"unit": "ms", "samples": values, **stats(values)} for name, values in metrics.items()}}
    finally:
        reviewer.context.close()
        participant.context.close()


# Browser clocks distinguish the action/automation before fetch, API fetch
# through JSON decoding, and decoded response through the visible result.
FOCUS_OBSERVER = """() => {
  const original = window.fetch.bind(window);
  window.focusSample = null;
  window.beginFocus = (kind, revision) => {
    window.focusSample = {kind, revision, start: performance.now(), calls: 0};
  };
  window.fetch = async (...args) => {
    const sample = window.focusSample;
    const path = new URL(String(args[0]), location.href).pathname;
    const match = sample && (sample.kind === 'revision'
      ? path.endsWith('/history/revisions/' + sample.revision)
      : path.endsWith('/history/diff'));
    if (!match) return original(...args);
    sample.calls++;
    sample.fetchStart = performance.now();
    const response = await original(...args);
    if (!response.ok) throw new Error('History measurement HTTP ' + response.status);
    const json = response.json.bind(response);
    response.json = async () => {
      const body = await json();
      if (sample.delay) await new Promise(resolve => setTimeout(resolve, sample.delay));
      sample.jsonEnd = performance.now();
      return body;
    };
    return response;
  };
  new MutationObserver(() => {
    const sample = window.focusSample;
    if (!sample || sample.jsonEnd === undefined || sample.domEnd !== undefined) return;
    const selector = sample.kind === 'revision' ? '[aria-label="Historical code"]' : '[aria-label="Revision diff"] pre .insert';
    const text = document.querySelector(selector)?.textContent;
    if (text === (sample.kind === 'revision' ? 'x'.repeat(sample.revision) : 'x')) sample.domEnd = performance.now();
  }).observe(document.body, {subtree: true, childList: true, characterData: true});
}"""


def focused(browser, base, count, delay):
    reviewer, participant, endpoint, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        rows = history.locator(".history-event")
        participant.get_by_label("Code editor").press_sequentially("x" * 120)
        expect(reviewer.get_by_label("Code editor")).to_have_text("x" * 120, timeout=15000)
        history.get_by_role("button", name="Refresh", exact=True).click()
        expect(history.get_by_role("button", name="Refresh", exact=True)).to_be_enabled()
        history.get_by_role("slider", name="History detail").press("End")
        expect(rows.first).to_contain_text("Revision 120 ")
        expect(rows).to_have_count(50)
        reviewer.evaluate(FOCUS_OBSERVER)
        metrics = {kind + suffix: [] for kind in ("revision", "diff")
                   for suffix in ("", "_action_to_fetch", "_api", "_response_to_dom")}

        def start(kind, revision):
            reviewer.evaluate("([kind, revision, delay]) => { beginFocus(kind, revision); focusSample.delay = delay; }", [kind, revision, delay])
            return monotonic()

        def finish(kind, started):
            reviewer.wait_for_function("() => focusSample?.domEnd !== undefined", timeout=10000)
            sample = reviewer.evaluate("focusSample")
            if sample["calls"] != 1 or not sample["start"] <= sample["fetchStart"] <= sample["jsonEnd"] <= sample["domEnd"]:
                raise AssertionError(f"Invalid {kind} timing sequence")
            metrics[kind].append((monotonic() - started) * 1000)
            metrics[kind + "_action_to_fetch"].append(sample["fetchStart"] - sample["start"])
            metrics[kind + "_api"].append(sample["jsonEnd"] - sample["fetchStart"])
            metrics[kind + "_response_to_dom"].append(sample["domEnd"] - sample["jsonEnd"])

        for index in range(count):
            revision = 119 - index % 2
            row = rows.nth(120 - revision)
            expect(row).to_contain_text(f"Revision {revision} ")
            started = start("revision", revision)
            row.click()
            expect(reviewer.get_by_label("Historical code")).to_have_text("x" * revision)
            finish("revision", started)
            started = start("diff", revision)
            history.get_by_role("button", name="Diff", exact=True).click()
            diff = history.get_by_role("region", name="Revision diff")
            diff.get_by_label("From").fill(str(revision - 1))
            diff.get_by_role("button", name="Compare", exact=True).click()
            expect(diff.locator("pre .insert")).to_have_text("x")
            finish("diff", started)
            history.get_by_role("button", name="Diff", exact=True).click()
        archive = reviewer.request.get(endpoint + "/history/export").json()
        if replay(archive) != "x" * 120 or archive["final_document"]["revision"] != 120:
            raise AssertionError("Focused history replay mismatch")
        return {"scenario": "history/revision-diff", "n": count, "warmup": 0, "correct": True,
                "revision": 120, "document_bytes": 120, "verified_iterations": count,
                "history_range": "fixed real revisions", "delay_ms": delay,
                "metrics": {key: {"unit": "ms", "samples": values, **stats(values)} for key, values in metrics.items()}}
    finally:
        reviewer.context.close()
        participant.context.close()


# The production snapshot API and browser render path are exercised for each
# revision. Only recorded timestamps are stretched to a fixed playback gap.
PLAYBACK_OBSERVER = r"""() => {
  const original = window.fetch.bind(window);
  window.playbackMeasurement = null;
  window.beginPlaybackMeasurement = (firstLine, initialLength) => {
    window.playbackMeasurement = {
      firstLine, initialLength, samples: {}, calls: 0,
      editor: document.querySelector('[aria-label="Historical code"]'),
      replacements: 0,
    };
  };
  window.fetch = async (...args) => {
    const measurement = window.playbackMeasurement;
    const path = new URL(String(args[0]), location.href).pathname;
    const match = path.match(/\/history\/revisions\/(\d+)$/);
    if (!measurement || !match) return original(...args);
    const revision = Number(match[1]);
    measurement.calls++;
    const sample = measurement.samples[revision] = {start: performance.now()};
    const response = await original(...args);
    if (!response.ok) throw new Error('Playback HTTP ' + response.status);
    const json = response.json.bind(response);
    response.json = async () => {
      const body = await json();
      sample.jsonEnd = performance.now();
      sample.correct = body.revision === revision &&
        body.text.length === measurement.initialLength + revision - 1 &&
        body.text.startsWith('x'.repeat(revision - 1) + measurement.firstLine + '\n');
      return body;
    };
    return response;
  };
  const observe = () => {
    const measurement = window.playbackMeasurement;
    const revision = Number(document.querySelector('[aria-label="Timeline revision"]')?.value);
    const sample = measurement?.samples[revision];
    if (!sample || sample.jsonEnd === undefined || sample.domEnd !== undefined) return;
    const editor = document.querySelector('[aria-label="Historical code"]');
    const text = editor?.querySelector('.cm-line')?.textContent;
    const label = document.querySelector('.recording-notice')?.textContent;
    if (text !== 'x'.repeat(revision - 1) + measurement.firstLine ||
        !label?.includes('Revision ' + revision + ' · Read-only')) return;
    sample.domEnd = performance.now();
    if (editor !== measurement.editor) measurement.replacements++;
    measurement.editor = editor;
    requestAnimationFrame(() => {
      sample.animationFrame = Number(document.querySelector('[aria-label="Timeline revision"]')?.value) === revision;
    });
  };
  new MutationObserver(observe).observe(document.body, {
    subtree: true, childList: true, characterData: true, attributes: true,
  });
}"""


def playback_focused(browser, base, speeds, trials):
    reviewer, participant, endpoint, _, _ = open_room(browser, base)
    try:
        history = reviewer.get_by_role("complementary", name="Room history")
        editor = participant.get_by_label("Code editor")
        historical = reviewer.get_by_label("Historical code")
        timeline = reviewer.get_by_role("slider", name="Timeline revision")
        button = lambda name: history.get_by_role("button", name=name, exact=True)
        gap = 320
        revisions = 21
        initial = "\n".join(f"# line {i:04d} " + "a" * 88 for i in range(300))
        first_line = initial.split("\n")[0]
        start = datetime.now(timezone.utc)

        def timestamps(route):
            response = route.fetch()
            assert response.ok, f"Playback list HTTP {response.status}"
            data = response.json()
            for revision in data["revisions"]:
                revision["recorded_at"] = (start + timedelta(milliseconds=gap * revision["revision"])).isoformat()
            route.fulfill(response=response, json=data)

        reviewer.route("**/history/revisions?*", timestamps)
        history.get_by_label("History detail").press("End")
        editor.fill(initial)
        expect(history.locator(".history-event").first).to_contain_text("Revision 1 ", timeout=15000)
        editor.press("Control+Home")
        editor.press_sequentially("x" * (revisions - 1))
        expect(history.locator(".history-event").first).to_contain_text(f"Revision {revisions} ", timeout=15000)
        expect(button("Play")).to_be_visible()
        reviewer.evaluate(PLAYBACK_OBSERVER)
        results = []
        for speed in speeds:
            metrics = {name: [] for name in ("api", "response_to_dom", "frame_interval", "elapsed")}
            replacements = []
            animation_frames = []
            for _ in range(trials):
                history.locator('[data-history-key="1"]').click()
                expect(timeline).to_have_value("1")
                expect(historical.locator(".cm-line").first).to_have_text(first_line)
                history.get_by_label("Playback speed").select_option(str(speed))
                reviewer.evaluate("args => beginPlaybackMeasurement(...args)", [first_line, len(initial)])
                button("Play").click()
                expect(timeline).to_have_value(str(revisions), timeout=20000)
                expect(button("Play")).to_be_visible()
                expect(historical.locator(".cm-line").first).to_have_text("x" * (revisions - 1) + first_line)
                reviewer.wait_for_function("n => playbackMeasurement.samples[n]?.animationFrame !== undefined", arg=revisions)
                measurement = reviewer.evaluate("""() => {
                    const value = playbackMeasurement;
                    playbackMeasurement = null;
                    delete value.editor;
                    return value;
                }""")
                samples = [measurement["samples"][str(revision)] for revision in range(1, revisions + 1)]
                assert measurement["calls"] == len(measurement["samples"]) == revisions
                assert all(sample["correct"] for sample in samples)
                # Revision 1 is already visible at the start; no DOM change is
                # required for that redundant read in either implementation.
                previous = samples[0]["jsonEnd"]
                for sample in samples[1:]:
                    assert sample["start"] <= sample["jsonEnd"] <= sample["domEnd"]
                    metrics["api"].append(sample["jsonEnd"] - sample["start"])
                    metrics["response_to_dom"].append(sample["domEnd"] - sample["jsonEnd"])
                    metrics["frame_interval"].append(sample["domEnd"] - previous)
                    previous = sample["domEnd"]
                metrics["elapsed"].append(previous - samples[0]["jsonEnd"])
                replacements.append(measurement["replacements"])
                animation_frames.append(sum(sample.get("animationFrame", False) for sample in samples[1:]))
            results.append({"scenario": "history/playback-multiline", "speed": speed, "trials": trials,
                            "document_bytes": len(initial), "revisions": revisions, "gap_ms": gap,
                            "nominal_elapsed_ms": (revisions - 1) * gap / speed,
                            "verified_frames": trials * (revisions - 1), "animation_frames": animation_frames,
                            "editor_replacements": replacements, "correct": True,
                            "metrics": {name: {"unit": "ms", "samples": values, **stats(values)} for name, values in metrics.items()}})
        archive = reviewer.request.get(endpoint + "/history/export").json()
        assert replay(archive) == "x" * (revisions - 1) + initial
        assert archive["final_document"]["revision"] == revisions
        return results
    finally:
        reviewer.context.close()
        participant.context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--focus", action="store_true", help="repeat revision and diff on a fixed document")
    parser.add_argument("--playback-speeds", type=int, nargs="+", choices=(1, 2, 4, 8, 16),
                        help="measure multiline playback at selected speeds")
    parser.add_argument("--trials", type=int, default=3)
    parser.add_argument("--count", type=int, default=30)
    parser.add_argument("--delay-ms", type=int, default=0, help="test-only delay before returning decoded JSON")
    args = parser.parse_args()
    if args.count < 2 or args.delay_ms < 0 or (args.delay_ms and not args.focus):
        parser.error("Require at least two observations and focused mode for delay control")
    if args.trials < 1 or (args.focus and args.playback_speeds):
        parser.error("Require positive trials and a single measurement mode")
    base = need("BASE_URL").rstrip("/")
    require_embedded(base)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        if args.playback_speeds:
            result = playback_focused(browser, base, args.playback_speeds, args.trials)
        else:
            result = focused(browser, base, args.count, args.delay_ms) if args.focus else measure(browser, base)
        print(json.dumps(result), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
