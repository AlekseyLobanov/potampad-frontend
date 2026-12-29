"""Local browser transport latency, with deterministic artificial edit-path delays.

Each participant uses its own performance.now clock. Delay is injected into
WS edit sends and incoming frames, HTTP updates and sync responses, or SSE
edit events and HTTP updates. These are configured delays, not network RTTs.
"""
import argparse
import json
from collections import Counter
from contextlib import ExitStack
from time import monotonic
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from stand_profile import require_embedded
from editor_perf import stats
from execution import configure_transport
from river import need, replay


OBSERVE = r"""({delay, drop, responseDelay}) => {
  const half = delay / 2;
  const wait = () => new Promise(resolve => setTimeout(resolve, half));
  const pending = [], samples = [], deliveries = [], seen = new Set(), transports = new Set();
  let id, maxPending = 0, skipped = false;
  window.syncBench = {pending, samples, deliveries, transports, maxPending: () => maxPending};
  window.syncBench.attach = () => {
    // The pinned CodeMirror view exposes its DOM tile; wrap the same dispatch
    // boundary used by EditorView.dispatch without changing the app bundle.
    const view = document.querySelector('[aria-label="Code editor"]')?.cmTile?.root?.view;
    if (!view || typeof view.dispatchTransactions !== 'function') throw new Error('CodeMirror transaction hook unavailable');
    const dispatch = view.dispatchTransactions.bind(view);
    view.dispatchTransactions = (transactions, editor) => {
      for (const transaction of transactions) {
        if (!transaction.docChanged || !transaction.isUserEvent('input.type')) continue;
        pending.push(performance.now());
        maxPending = Math.max(maxPending, pending.length);
      }
      dispatch(transactions, editor);
    };
  };
  function canonical(event, mode) {
    if (event?.type !== 'edit.accepted' || event.payload.client_id !== id) return;
    transports.add(mode);
    if (seen.has(event.event_seq)) return;
    seen.add(event.event_seq);
    for (const update of event.payload.updates) {
      if (drop && !skipped && samples.length > 0) { skipped = true; continue; }
      if (!pending.length) throw new Error('Unmatched canonical edit');
      samples.push(performance.now() - pending.shift());
      deliveries.push(mode);
    }
  }
  const fetch = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const path = String(args[0]);
    if (/\/updates$/.test(path)) {
      id = JSON.parse(args[1].body).client_id;
      await wait();
    }
    const response = await fetch(...args);
    if (response.ok && /\/clients$/.test(path) && args[1]?.method === 'POST') {
      id = (await response.clone().json()).client_id;
    }
    if (response.ok && /\/sync\?/.test(path)) {
      await wait();
      if (responseDelay) await new Promise(resolve => setTimeout(resolve, responseDelay));
      for (const event of (await response.clone().json()).events) canonical(event, 'http');
    }
    return response;
  };
  const NativeWS = window.WebSocket;
  window.WebSocket = class extends NativeWS {
    send(data) {
      const message = JSON.parse(data);
      if (message.type !== 'edit.push') return super.send(data);
      id = message.payload.client_id;
      setTimeout(() => { if (this.readyState === NativeWS.OPEN) super.send(data); }, half);
    }
    set onmessage(handler) {
      super.onmessage = handler && (event => {
        setTimeout(() => {
          if (this.readyState !== NativeWS.OPEN) return;
          canonical(JSON.parse(event.data), 'ws');
          handler.call(this, event);
        }, half);
      });
    }
  };
  const NativeSource = window.EventSource;
  window.EventSource = class extends NativeSource {
    addEventListener(type, handler, options) {
      if (type !== 'edit.accepted') return super.addEventListener(type, handler, options);
      return super.addEventListener(type, event => setTimeout(() => {
        if (options?.signal?.aborted || this.readyState === NativeSource.CLOSED) return;
        canonical(JSON.parse(event.data), 'sse');
        handler.call(this, event);
      }, half), options);
    }
  };
}"""


def validate_samples(result, count, mode):
    assert len(result["samples"]) == count and result["pending"] == 0, "Missing canonical edit measurement"
    assert len(result["deliveries"]) == count, "Missing delivery metadata"
    # WS/SSE recovery may fetch canonical events via HTTP before a delayed
    # stream frame arrives. Require the selected transport and report which
    # path delivered each measurement, including catch-up.
    transports = set(result["transports"])
    assert mode in transports and transports <= {mode, "http"}, f"Unexpected transport: {result['transports']}"


def measure(browser, base, mode, peers, delay, count, drop=False, response_delay=0):
    with ExitStack() as stack:
        pages = []
        alias = "sync-perf-" + uuid4().hex[:12]
        endpoint = base + "/api/v1/rooms/" + alias
        for index in range(peers):
            context = stack.enter_context(browser.new_context())
            page = context.new_page()
            configure_transport(page, mode)
            # Install after configuring transport so non-WS modes remain blocked.
            page.add_init_script("(" + OBSERVE + ")(" + json.dumps({"delay": delay, "drop": drop and index == 0, "responseDelay": response_delay}) + ")")
            if index == 0:
                created = page.request.post(base + "/api/v1/rooms", data={"alias": alias, "display_name": "Owner"}, headers={"Origin": base, "X-PotamPad-CSRF": "1"})
                assert created.status == 201
            page.goto(base + "/r/" + alias)
            if index:
                page.get_by_label("Display name").fill(f"Peer {index}")
                page.get_by_role("button", name="Join room", exact=True).click()
            expect(page.locator(".status [aria-live]")).to_have_text("Synced", timeout=20000)
            page.evaluate("syncBench.attach()")
            pages.append(page)
        # Prove the configured transport on an initial real edit before
        # inducing a fault, then keep every measurement in the same series.
        for index, page in enumerate(pages):
            page.get_by_label("Code editor").press(chr(ord("a") + index))
        for page in pages:
            page.wait_for_function("mode => syncBench.samples.length === 1 && syncBench.transports.has(mode)", arg=mode, timeout=30000)
        for iteration in range(1, count):
            if iteration == count // 2:
                pages[-1].context.set_offline(True)
            for index, page in enumerate(pages):
                editor = page.get_by_label("Code editor")
                editor.press("End")
                offline_edit = index == peers - 1 and iteration >= count // 2
                editor.press("f" if offline_edit else chr(ord("a") + index))
        expect(pages[-1].locator(".status [aria-live]")).to_have_text("Offline · pending")
        pages[-1].wait_for_timeout(500)
        during = pages[0].request.get(endpoint + "/document")
        assert during.ok and "f" not in during.json()["text"], "Offline edit reached server before reconnect"
        recovery = monotonic()
        pages[-1].context.set_offline(False)
        for page in pages:
            expect(page.locator(".status [aria-live]")).to_have_text("Synced", timeout=30000)
        doc = pages[0].request.get(endpoint + "/document").json()
        assert doc["revision"] == peers * count
        expected = Counter({chr(ord("a") + i): count for i in range(peers)})
        offline_count = count - count // 2
        expected[chr(ord("a") + peers - 1)] -= offline_count
        expected["f"] = offline_count
        assert Counter(doc["text"]) == expected
        for page in pages:
            expect(page.get_by_label("Code editor")).to_have_text(doc["text"], timeout=30000)
        recovery_ms = (monotonic() - recovery) * 1000
        archive = pages[0].request.get(endpoint + "/history/export").json()
        assert replay(archive) == doc["text"]
        result = {"scenario": f"sync/{mode}/{peers}/{delay}", "correct": True, "n": count,
                  "warmup": 0, "delay_ms": delay, "response_delay_ms": response_delay, "recovery_ms": recovery_ms, "verified_revision": doc["revision"], "participants": []}
        for page in pages:
            measured = page.evaluate("""() => ({samples: syncBench.samples, pending: syncBench.pending.length,
                transports: [...syncBench.transports], deliveries: syncBench.deliveries, max_pending: syncBench.maxPending()})""")
            validate_samples(measured, count, mode)
            result["participants"].append({**measured, **stats(measured["samples"]), "unit": "ms"})
        result["verified_operations"] = sum(len(peer["samples"]) for peer in result["participants"])
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--modes", default="ws,sse,http")
    parser.add_argument("--peers", default="2,5")
    parser.add_argument("--delays", default="50,500,1500")
    parser.add_argument("--count", type=int, default=8)
    parser.add_argument("--drop-sample", action="store_true")
    parser.add_argument("--response-delay-ms", type=int, default=0, help="test-only extra HTTP sync response delay")
    args = parser.parse_args()
    if args.count < 2 or args.response_delay_ms < 0 or (args.response_delay_ms and args.modes != "http"):
        parser.error("Require at least two operations and HTTP-only mode for response delay control")
    base = need("BASE_URL").rstrip("/")
    require_embedded(base)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for mode in args.modes.split(","):
            for peers in map(int, args.peers.split(",")):
                for delay in map(int, args.delays.split(",")):
                    assert mode in ("ws", "sse", "http") and peers in (2, 5) and delay >= 0
                    print(json.dumps(measure(browser, base, mode, peers, delay, args.count, args.drop_sample, args.response_delay_ms)), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
