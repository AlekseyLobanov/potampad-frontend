"""Measure time from Run to rendered output in the embedded application."""
import json
import os
from time import sleep
from math import ceil
from statistics import median
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from stand_profile import require_embedded


OBSERVER = r"""
(() => {
  const request = window.fetch.bind(window);
  let sample, previous;
  const send = WebSocket.prototype.send;
  const heldEdits = [];
  window.holdExecutionEdits = false;
  WebSocket.prototype.send = function(data) {
    if (window.holdExecutionEdits && typeof data === 'string' && JSON.parse(data).type === 'edit.push') {
      heldEdits.push([this, data]);
      return;
    }
    return send.call(this, data);
  };
  window.collectExecution = (expected = "hello") => {
    previous = document.querySelector('[aria-label="Standard output"]');
    for (const mark of performance.getEntriesByType("mark")) {
      if (mark.name.startsWith("potampad.execution.")) performance.clearMarks(mark.name);
    }
    sample = { ranges: [], failures: [], expected };
  };
  window.executionSample = () => sample;
  document.addEventListener('click', event => {
    if (sample && event.target instanceof Element && event.target.closest('button')?.textContent.trim() === 'Run') {
      sample.start = performance.now();
      sample.pendingAtClick = document.querySelector('.status [aria-live]')?.textContent === 'Saving';
      window.holdExecutionEdits = false;
      for (const [socket, data] of heldEdits.splice(0)) send.call(socket, data);
      const until = sample.start + (window.executionTestDelay ?? 0);
      while (performance.now() < until) {}
    }
  }, true);
  new MutationObserver(() => {
    if (window.executionDropResult || !sample?.start || sample.end !== undefined) return;
    const output = document.querySelector('[aria-label="Standard output"]');
    if (!output || output === previous || output.textContent.trim() !== sample.expected) return;
    sample.end = performance.now();
    const phases = ['preparation-start', 'preparation-end', 'sync-start', 'sync-end', 'finish-submit', 'result-event'];
    sample.marks = Object.fromEntries(phases.map(phase => [
      phase, performance.getEntriesByName('potampad.execution.' + phase).at(-1)?.startTime,
    ]));
  }).observe(document, { subtree: true, childList: true, characterData: true });

  window.fetch = async (...args) => {
    const url = String(args[0]);
    const entry = sample;
    const kind = /\/runs$/.test(url) ? "start" : /\/runs\/[^/]+\/finish$/.test(url) ? "finish" : undefined;
    const interval = kind && entry?.start !== undefined ? {kind, start: performance.now(), end: null} : null;
    if (interval) entry.ranges.push(interval);
    try {
      const response = await request(...args);
      if (interval && !response.ok) entry.failures.push({kind, status: response.status});
      return response;
    }
    finally {
      if (interval) interval.end = performance.now();
    }
  };
})();
"""

SOURCES = {
    "python": "print('hello')",
    "go": 'package main\nimport "fmt"\nfunc main(){ fmt.Println("hello") }',
}


def latency(sample):
    full = sample["end"] - sample["start"]
    cursor = sample["start"]
    network = 0
    for interval in sorted(sample["ranges"], key=lambda item: item["start"]):
        start = max(cursor, interval["start"])
        finished = interval["end"]
        end = min(sample["end"], finished if finished is not None else sample["end"])
        if start < end:
            network += end - start
            cursor = end
    return full, full - network


def phase_times(sample):
    marks = sample["marks"]
    required = {"preparation-start", "preparation-end", "sync-start", "sync-end", "finish-submit", "result-event"}
    assert set(marks) == required and all(stamp is not None and sample["start"] <= stamp <= sample["end"] for stamp in marks.values()), "Missing or out-of-range execution phase"
    assert marks["preparation-start"] <= marks["preparation-end"] <= marks["sync-start"] <= marks["sync-end"] <= marks["finish-submit"] <= marks["result-event"], "Execution phases out of order"
    return {
        "preparation": marks["preparation-end"] - marks["preparation-start"],
        "synchronization": marks["sync-end"] - marks["sync-start"],
        "delivery_from_submit": marks["result-event"] - marks["finish-submit"],
        "render_to_dom": sample["end"] - marks["result-event"],
    }


def stats(values):
    ordered = sorted(values)
    assert ordered, "No performance samples"
    return {"n": len(ordered), "p50_ms": median(ordered), "p95_ms": ordered[ceil(.95 * len(ordered)) - 1], "max_ms": ordered[-1], "samples_ms": values}


def measure(browser, base, language, delay_ms):
    page = browser.new_page()
    page.add_init_script(OBSERVER)
    alias = "performance-" + uuid4().hex[:15]
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    created = page.request.post(f"{base}/api/v1/rooms", data={"alias": alias, "language": language, "display_name": "Alex"}, headers=headers)
    assert created.status == 201, created.status
    page.goto(f"{base}/r/{alias}")
    page.evaluate("ms => window.executionTestDelay = ms", delay_ms)
    if os.environ.get("EXECUTION_TEST_DROP_RESULT") == "1":
        page.evaluate("window.executionDropResult = true")
    expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
    page.get_by_role("button", name="Room actions").click()
    execution = page.get_by_role("switch", name="Code execution")
    execution.click()
    expect(execution).to_be_checked()
    expect(execution).to_be_visible()
    execution.press("Escape")
    run = page.get_by_role("button", name="Run", exact=True)
    expect(run).to_be_enabled()
    editor = page.get_by_label("Code editor")
    editor.fill(SOURCES[language])
    expect(editor).to_contain_text("hello")
    endpoint = f"{base}/api/v1/rooms/{alias}"
    for _ in range(100):
        document = page.request.get(endpoint + "/document")
        if document.ok and document.json()["text"] == SOURCES[language]:
            break
        sleep(0.05)
    else:
        raise AssertionError("Benchmark source did not synchronize")
    expect(page.get_by_text("Synced", exact=True)).to_be_visible()
    full, local, start_wait, finish_wait = [], [], [], []
    cold = None
    cold_phases = None
    phases = {}
    count = int(os.environ.get("EXECUTION_PERF_COUNT", "30"))
    assert count > 0
    readiness = []
    for index in range(count + 2):
        if index:
            page.wait_for_function(
                "([language, generation]) => (performance.getEntriesByName('potampad.runtime-ready.' + language).at(-1)?.detail ?? 0) >= generation",
                arg=[language, index + 1], timeout=60000,
            )
        page.evaluate("window.collectExecution()")
        run.click()
        page.wait_for_function("""() => {
          const s = window.executionSample();
          return s?.end !== undefined || s?.failures.length > 0;
        }""", timeout=25000)
        failure = page.evaluate("window.executionSample().failures")
        assert not failure, f"Run API failure: {failure}"
        sample = page.evaluate("window.executionSample()")
        expect(page.get_by_label("Standard output")).to_have_text("hello")
        observed, processing = latency(sample)
        measured = phase_times(sample)
        if index == 0:
            cold = observed
            cold_phases = {name: round(value, 2) for name, value in measured.items()}
        if index >= 2:
            full.append(observed)
            local.append(processing)
            for name, value in measured.items():
                phases.setdefault(name, []).append(value)
            by_kind = {item["kind"]: item for item in sample["ranges"]}
            for kind, values in (("start", start_wait), ("finish", finish_wait)):
                interval = by_kind.get(kind)
                if interval and interval["end"] is not None and interval["end"] <= sample["end"]:
                    values.append(interval["end"] - interval["start"])
        page.wait_for_function(
            "([language, generation]) => (performance.getEntriesByName('potampad.runtime-ready.' + language).at(-1)?.detail ?? 0) >= generation",
            arg=[language, index + 2], timeout=60000,
        )
        ready = page.evaluate("language => performance.getEntriesByName('potampad.runtime-ready.' + language).at(-1).startTime", language)
        if index >= 2:
            readiness.append(max(0, ready - sample["end"]))
        sleep(1.05)
    # A different result proves the last local edit was included in the run.
    pending_source = SOURCES[language].replace("hello", "pending")
    page.evaluate("() => { window.holdExecutionEdits = true; window.collectExecution('pending'); }")
    editor.fill(pending_source)
    expect(page.locator(".status [aria-live]")).to_have_text("Saving")
    run.click()
    page.wait_for_function("() => window.executionSample()?.end !== undefined || window.executionSample()?.failures.length > 0", timeout=25000)
    pending = page.evaluate("window.executionSample()")
    assert not pending["failures"], f"Pending run API failure: {pending['failures']}"
    assert pending["pendingAtClick"], "Run did not start while a local edit was pending"
    phase_times(pending)
    expect(page.get_by_label("Standard output")).to_have_text("pending")
    document = page.request.get(endpoint + "/document")
    assert document.ok and document.json()["text"] == pending_source, "Pending source did not synchronize"
    pending_full, pending_local = latency(pending)
    page.close()
    return {"language": language, "pending_full_ms": pending_full, "pending_local_ms": pending_local, "cold_ms": round(cold, 2), "cold_phases_ms": cold_phases,
            "warm_phases": {name: stats(values) for name, values in phases.items()}, "full": stats(full), "local": stats(local), "start_fetch": stats(start_wait) if start_wait else None, "finish_fetch_if_before_dom": stats(finish_wait) if finish_wait else None, "next_worker_after_dom": stats(readiness), "n": count, "warmup": 1, "verified_runs": len(full) + 3, "correct": True}


def main():
    base = os.environ["BASE_URL"].rstrip("/")
    require_embedded(base)
    delay_ms = int(os.environ.get("EXECUTION_TEST_DELAY_MS", "0"))
    languages = os.environ.get("EXECUTION_LANGUAGES", "python,go").split(",")
    assert latency({"start": 0, "end": 150, "ranges": [{"start": 20, "end": 30}]})[1] > 100
    assert latency({"start": 0, "end": 150, "ranges": [{"start": 90, "end": None}]}) == (150, 90)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        results = [measure(browser, base, language, delay_ms) for language in languages]
        browser.close()
    print(json.dumps(results), flush=True)
    return int(any(result["local"]["p95_ms"] > 100 for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
