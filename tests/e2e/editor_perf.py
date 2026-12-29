"""Measure keyboard input on disposable production rooms, with verified delivery."""
import argparse
import json
from math import ceil
from statistics import median
from time import monotonic, sleep
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from stand_profile import require_embedded

from river import need


OBSERVE = """delay => {
  const editor = document.querySelector('[aria-label="Code editor"]');
  const line = () => editor.querySelector('.cm-line:last-child');
  const samples = [], pending = [];
  let count = 0;
  window.editorSamples = samples;
  document.addEventListener('keydown', event => {
    if (event.key !== 'x' || !editor.contains(event.target)) return;
    const sample = { start: performance.now(), expected: ++count };
    pending.push(sample);
    while (performance.now() - sample.start < delay) {}
  }, true);
  new MutationObserver(() => {
    const text = line()?.textContent;
    while (pending.length && text === 'x'.repeat(pending[0].expected)) {
      const sample = pending.shift();
      sample.dom = performance.now() - sample.start;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        sample.raf = performance.now() - sample.start;
        samples.push(sample);
      }));
    }
  }).observe(editor, { subtree: true, childList: true, characterData: true });
}"""


def stats(values):
    assert values
    return {"p50_ms": median(values), "p95_ms": sorted(values)[ceil(len(values) * .95) - 1], "max_ms": max(values)}


def wait_document(page, endpoint, expected, revision):
    deadline = monotonic() + 15
    while monotonic() < deadline:
        response = page.request.get(endpoint + "/document")
        assert response.ok, f"Document HTTP {response.status}"
        doc = response.json()
        if doc["text"] == expected and doc["revision"] == revision:
            expect(page.locator(".status [aria-live]")).to_have_text("Synced")
            return
        sleep(.05)
    raise AssertionError("Document text or revision did not match")


def measure(browser, base, size, mode, count, warmup, delay):
    with browser.new_context(viewport={"width": 1440, "height": 900}) as context:
        page = context.new_page()
        alias = "editor-perf-" + uuid4().hex[:12]
        api = base + "/api/v1/rooms"
        endpoint = api + "/" + alias
        response = page.request.post(api, headers={"Origin": base, "X-PotamPad-CSRF": "1"},
                                     data={"alias": alias, "display_name": "Benchmark"})
        assert response.status == 201, f"Room creation HTTP {response.status}"
        page.goto(base + "/r/" + alias)
        expect(page.locator(".status [aria-live]")).to_have_text("Synced", timeout=15000)
        editor = page.get_by_label("Code editor", exact=True)
        prefix = "0123456789" * 10 + "\n"
        prefix = prefix * 900 if size == "large" else ""
        revision = 0
        if prefix:
            editor.fill(prefix)
            editor.press("Control+End")
            revision = 1
            wait_document(page, endpoint, prefix, revision)
        else:
            editor.click()
        expect(editor.locator(".cm-line").last).to_have_text("")
        page.evaluate(OBSERVE, delay)
        total = count + warmup
        start = monotonic()
        for i in range(total):
            if mode == "scheduled":
                sleep(max(0, start + i * .12 - monotonic()))
            page.keyboard.press("x")
            if mode == "sequential":
                page.wait_for_function("n => window.editorSamples.length === n", arg=i + 1, timeout=3000)
        page.wait_for_function("n => window.editorSamples.length === n", arg=total, timeout=5000)
        samples = page.evaluate("window.editorSamples")
        assert [s["expected"] for s in samples] == list(range(1, total + 1)), "Missing or reordered input measurements"
        wait_document(page, endpoint, prefix + "x" * total, revision + total)
        result = {"scenario": f"editor/{size}/{mode}", "chromium": browser.version,
                  "n": count, "warmup": warmup, "correct": True, "delay_ms": delay,
                  "verified_revision": revision + total}
        for key in ("dom", "raf"):
            values = [s[key] for s in samples[warmup:]]
            result[key] = {"unit": "ms", "samples": values, **stats(values)}
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=30)
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--delay-ms", type=int, default=0)
    parser.add_argument("--sizes", default="short,large")
    parser.add_argument("--modes", default="sequential,scheduled")
    args = parser.parse_args()
    if args.count < 1 or args.warmup < 0 or args.delay_ms < 0:
        parser.error("Require positive count and nonnegative warmup/delay")
    base = need("BASE_URL").rstrip("/")
    require_embedded(base)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for size in args.sizes.split(","):
            for mode in args.modes.split(","):
                assert size in ("short", "large") and mode in ("sequential", "scheduled")
                print(json.dumps(measure(browser, base, size, mode, args.count, args.warmup, args.delay_ms)), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
