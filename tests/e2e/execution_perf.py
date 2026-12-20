"""Measure time from Run to rendered output in the embedded application."""
import json
import os
from time import sleep
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


OBSERVER = r"""
(() => {
  const request = window.fetch.bind(window);
  let sample, previous, pending, resolve;
  window.collectExecution = () => {
    previous = document.querySelector('[aria-label="Standard output"]');
    sample = { ranges: [] };
    pending = new Promise(finish => { resolve = finish; });
  };
  window.executionMeasurement = () => pending;
  document.addEventListener('click', event => {
    if (sample && event.target instanceof Element && event.target.closest('button')?.textContent.trim() === 'Run') {
      sample.start = performance.now();
      const until = sample.start + (window.executionTestDelay ?? 0);
      while (performance.now() < until) {}
    }
  }, true);
  new MutationObserver(() => {
    if (!resolve || !sample?.start) return;
    const output = document.querySelector('[aria-label="Standard output"]');
    if (!output || output === previous || output.textContent.trim() !== 'hello') return;
    sample.end = performance.now();
    const phases = ['preparation-start', 'preparation-end', 'sync-start', 'sync-end', 'finish-submit', 'result-event'];
    sample.marks = Object.fromEntries(phases.map(phase => [
      phase, performance.getEntriesByName('potampad.execution.' + phase).at(-1)?.startTime,
    ]));
    const finish = resolve;
    resolve = undefined;
    requestAnimationFrame(() => finish(sample));
  }).observe(document, { subtree: true, childList: true, characterData: true });

  window.fetch = async (...args) => {
    const url = String(args[0]);
    const entry = sample;
    const kind = /\/runs$/.test(url) ? "start" : /\/runs\/[^/]+\/finish$/.test(url) ? "finish" : undefined;
    const start = performance.now();
    try { return await request(...args); }
    finally {
      if (kind && entry?.start) entry.ranges.push({ kind, start, end: performance.now() });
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
        end = min(sample["end"], interval["end"])
        if start < end:
            network += end - start
            cursor = end
    return full, full - network


def phase_times(sample):
    marks = sample["marks"]
    assert all(sample["start"] <= stamp <= sample["end"] for stamp in marks.values()), sample
    return {
        "preparation": marks["preparation-end"] - marks["preparation-start"],
        "synchronization": marks["sync-end"] - marks["sync-start"],
        "delivery_from_submit": marks["result-event"] - marks["finish-submit"],
        "render_to_dom": sample["end"] - marks["result-event"],
    }


def stats(values):
    ordered = sorted(values)
    return {"p50_ms": round((ordered[14] + ordered[15]) / 2, 2), "p95_ms": round(ordered[28], 2)}


def measure(browser, base, language, delay_ms):
    page = browser.new_page()
    page.add_init_script(OBSERVER)
    alias = "performance-" + uuid4().hex[:15]
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    created = page.request.post(f"{base}/api/v1/rooms", data={"alias": alias, "language": language}, headers=headers)
    assert created.status == 201, created.status
    page.goto(f"{base}/r/{alias}")
    page.evaluate("ms => window.executionTestDelay = ms", delay_ms)
    expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
    page.get_by_role("button", name="Room actions").click()
    page.get_by_role("button", name="Code execution", exact=True).click()
    page.get_by_role("checkbox", name="Enable code execution").check()
    expect(page.get_by_role("dialog", name="Code execution")).to_have_count(0)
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
    for index in range(32):
        if index:
            page.wait_for_function(
                "([language, generation]) => (performance.getEntriesByName('potampad.runtime-ready.' + language).at(-1)?.detail ?? 0) >= generation",
                arg=[language, index + 1], timeout=60000,
            )
        page.evaluate("window.collectExecution()")
        run.click()
        expect(page.get_by_label("Standard output")).to_have_text("hello", timeout=25000)
        sample = page.evaluate("window.executionMeasurement()")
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
            start_wait.append(by_kind["start"]["end"] - by_kind["start"]["start"] if "start" in by_kind else 0)
            finish_wait.append(by_kind["finish"]["end"] - by_kind["finish"]["start"] if "finish" in by_kind else 0)
        sleep(1.05)
    page.close()
    return {"language": language, "cold_ms": round(cold, 2), "cold_phases_ms": cold_phases,
            "warm_phases": {name: stats(values) for name, values in phases.items()}, "full": stats(full), "local": stats(local), "start_fetch": stats(start_wait), "finish_fetch_if_before_dom": stats(finish_wait)}


def main():
    base = os.environ["BASE_URL"].rstrip("/")
    delay_ms = int(os.environ.get("EXECUTION_TEST_DELAY_MS", "0"))
    languages = os.environ.get("EXECUTION_LANGUAGES", "python,go").split(",")
    assert latency({"start": 0, "end": 150, "ranges": [{"start": 20, "end": 30}]})[1] > 100
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        results = [measure(browser, base, language, delay_ms) for language in languages]
        browser.close()
    print(json.dumps(results), flush=True)
    return int(any(result["local"]["p95_ms"] > 100 for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
