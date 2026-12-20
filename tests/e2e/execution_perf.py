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
    const finish = resolve;
    resolve = undefined;
    requestAnimationFrame(() => finish(sample));
  }).observe(document, { subtree: true, childList: true, characterData: true });

  window.fetch = async (...args) => {
    const url = String(args[0]);
    const entry = sample;
    const command = /\/runs$|\/runs\/[^/]+\/finish$/.test(url);
    const start = performance.now();
    try { return await request(...args); }
    finally {
      if (command && entry?.start) entry.ranges.push({ start, end: performance.now() });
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
    page.get_by_label("Code editor").fill(SOURCES[language])
    expect(page.get_by_text("Synced", exact=True)).to_be_visible()
    run = page.get_by_role("button", name="Run", exact=True)
    full, local = [], []
    cold = None
    for index in range(32):
        page.evaluate("window.collectExecution()")
        run.click()
        expect(page.get_by_label("Standard output")).to_have_text("hello", timeout=25000)
        sample = page.evaluate("window.executionMeasurement()")
        observed, processing = latency(sample)
        if index == 0:
            cold = observed
        if index >= 2:
            full.append(observed)
            local.append(processing)
        sleep(1.05)
    page.close()
    return {"language": language, "cold_ms": round(cold, 2), "full": stats(full), "local": stats(local)}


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
