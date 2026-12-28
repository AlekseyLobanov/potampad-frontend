"""Browser checks for the two interpreters on the disposable execution page."""
import os
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright


def test_isolation():
    base = os.environ.get("BASE_URL", "http://127.0.0.1:5173").rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page()
        requests = []
        page.on("request", lambda request: requests.append(request.url))
        page.goto(f"{base}/tests/e2e/execution_sandbox.html")
        page.wait_for_function("typeof window.runSandbox === 'function'")
        python = """
import js
for name in ('document', 'parent', 'location', 'Worker', 'SharedWorker',
             'fetch', 'WebSocket', 'indexedDB', 'localStorage', 'navigator'):
    assert not hasattr(js, name), name
try:
    input()
except EOFError:
    print('Hello Python')
else:
    raise AssertionError('stdin did not close')
"""
        go = """
package main
import ("fmt"; "io"; "os")
func main() {
    // The local filesystem and os are absent from this interpreter.
    fmt.Println(io.EOF, os.Args)
}
"""
        result = page.evaluate("source => window.runSandbox('python', source)", python)
        assert result["status"] == "completed", result
        assert result["stdout"] == "Hello Python\n", result
        assert page.evaluate("window.frameIsOpaque"), "sandbox can read its parent origin"
        result = page.evaluate(
            """() => window.runSandbox('go', 'package main; import "fmt"; func main() { fmt.Println("Hello Go") }')"""
        )
        assert result["status"] == "completed", result
        assert result["stdout"] == "Hello Go\n", result
        for source in (go, 'package main; import "syscall/js"; func main() { js.Global() }'):
            denied = page.evaluate("source => window.runSandbox('go', source)", source)
            assert denied["status"] == "error", denied
        location = urlsplit(base)
        network = f"""
try:
    import socket
    with socket.create_connection(({location.hostname!r}, {location.port}), timeout=0.25):
        raise AssertionError('socket connected')
except (OSError, ImportError, NotImplementedError):
    print('socket unavailable')
"""
        denied = page.evaluate("source => window.runSandbox('python', source)", network)
        assert denied["status"] == "completed", denied
        assert denied["stdout"] == "socket unavailable\n", denied
        limits = page.evaluate("""() => window.runSandbox('python',
            "import sys; sys.stdout.write('x' * 65535); sys.stdout.flush(); sys.stderr.write('я')")""")
        assert limits["status"] == "output_limit", limits["status"]
        assert len(limits["stdout"]) == 65535 and limits["stderr"] == ""
        hanging = page.evaluate("""() => window.runSandbox('python',
            "while True: pass", { executionTimeoutMs: 250 })""")
        assert hanging["status"] == "timed_out", hanging
        page.evaluate("""() => window.runSandbox('python',
            "from pathlib import Path; Path('/tmp/potampad-test').write_text('probe')")""")
        clean = page.evaluate("""() => window.runSandbox('python',
            "from pathlib import Path; assert not Path('/tmp/potampad-test').exists(); print('clean')")""")
        assert clean["stdout"] == "clean\n", clean
        assert all(url.startswith((base + "/", "blob:null/")) for url in requests), requests
        assert page.url == f"{base}/tests/e2e/execution_sandbox.html"
        browser.close()


def test_embedded_isolation():
    """Exercise the shipped Run UI and persist each result on a disposable server."""
    from time import sleep
    from uuid import uuid4
    from playwright.sync_api import expect

    base = os.environ["BASE_URL"].rstrip("/")
    headers = {"Origin": base, "X-PotamPad-CSRF": "1"}
    location = urlsplit(base)
    python = """
import js
for name in ('document', 'parent', 'location', 'Worker', 'SharedWorker',
             'fetch', 'WebSocket', 'indexedDB', 'localStorage', 'navigator'):
    assert not hasattr(js, name), name
try:
    input()
except EOFError:
    print('Hello Python')
else:
    raise AssertionError('stdin did not close')
"""
    network = f"""
try:
    import socket
    with socket.create_connection(({location.hostname!r}, {location.port}), timeout=0.25):
        raise AssertionError('socket connected')
except (OSError, ImportError, NotImplementedError):
    print('socket unavailable')
"""
    go = 'package main; import "fmt"; func main() { fmt.Println("Hello Go") }'
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for language in ("python", "go"):
            page = browser.new_page()
            requests = []
            page.on("request", lambda request: requests.append(request.url))
            alias = "sandbox-" + uuid4().hex[:15]
            endpoint = f"{base}/api/v1/rooms/{alias}"
            created = page.request.post(f"{base}/api/v1/rooms", data={"alias": alias, "language": language, "display_name": "Alex"}, headers=headers)
            assert created.status == 201, created.status
            page.goto(f"{base}/r/{alias}")
            if os.environ.get("POTAMPAD_E2E_REQUIRE_INSECURE_ORIGIN") == "1":
                assert page.evaluate("location.protocol === 'http:' && !isSecureContext && !crypto.subtle && !crypto.randomUUID")
            expect(page.get_by_text("Synced", exact=True)).to_be_visible(timeout=15000)
            page.get_by_role("button", name="Room actions").click()
            execution = page.get_by_role("switch", name="Code execution")
            execution.click()
            expect(execution).to_be_checked()
            expect(execution).to_be_visible()
            execution.press("Escape")
            run = page.get_by_role("button", name="Run", exact=True)
            expect(run).to_be_enabled()

            editor_client = page.request.post(endpoint + "/clients", data={"protocol_version": 2}, headers=headers)
            assert editor_client.status == 201, editor_client.status
            client_id = editor_client.json()["client_id"]

            def execute(source, check_frame=False):
                document = page.request.get(endpoint + "/document")
                assert document.ok, document.status
                current = document.json()
                width = len(current["text"].encode("utf-16-le")) // 2
                update = page.request.post(endpoint + "/updates", data={
                    "protocol_version": 2, "client_id": client_id, "batch_id": str(uuid4()),
                    "base_revision": current["revision"],
                    "updates": [{"changes": [[width, *source.split("\n")]]}],
                }, headers=headers)
                assert update.ok, update.status
                page.wait_for_function("""
                    source => [...document.querySelectorAll('.cm-content .cm-line')]
                      .map(line => line.textContent).join('\\n') === source
                """, arg=source, timeout=10000)
                expect(page.get_by_text("Synced", exact=True)).to_be_visible()
                expect(run).to_be_enabled(timeout=15000)
                with page.expect_response(lambda response: response.url.startswith(endpoint + "/runs/") and response.url.endswith("/finish"), timeout=70000) as response:
                    run.click()
                    if check_frame:
                        page.wait_for_function("""
                            () => [...document.querySelectorAll('iframe')].some(frame =>
                              frame.getAttribute('sandbox') === 'allow-scripts' &&
                              frame.getAttribute('srcdoc')?.includes("connect-src 'none'") &&
                              frame.contentDocument === null)
                        """, timeout=60000)
                assert response.value.ok, response.value.status
                run_id = response.value.url.split("/")[-2]
                feed = page.request.get(endpoint + "/history/feed?kind=run")
                assert feed.ok, feed.status
                result = next(item["run"]["result"] for item in feed.json()["items"] if item["run"]["run_id"] == run_id)
                sleep(1.05)
                return result

            if language == "python":
                result = execute(python, check_frame=True)
                assert result["status"] == "completed" and result["stdout"] == "Hello Python\n", result
                result = execute(network)
                assert result["status"] == "completed" and result["stdout"] == "socket unavailable\n", result
                result = execute("import sys; sys.stdout.write('x' * 65535); sys.stdout.flush(); sys.stderr.write('я')")
                assert result["status"] == "output_limit" and len(result["stdout"]) == 65535 and result["stderr"] == ""
                assert execute("while True: pass")["status"] == "timed_out"
                assert execute("from pathlib import Path; Path('/tmp/potampad-test').write_text('probe')")["status"] == "completed"
                result = execute("from pathlib import Path; assert not Path('/tmp/potampad-test').exists(); print('clean')")
                assert result["status"] == "completed" and result["stdout"] == "clean\n", result
            else:
                result = execute(go, check_frame=True)
                assert result["status"] == "completed" and result["stdout"] == "Hello Go\n", result
                for package in ("os", "net", "syscall/js"):
                    result = execute(f'package main; import _ "{package}"; func main() {{}}')
                    assert result["status"] == "error" and package in result["stderr"], result
            assert all(url.startswith((base + "/", "blob:null/")) for url in requests), requests
            assert page.url == f"{base}/r/{alias}"
            print(f"embedded isolation OK: {language}", flush=True)
            page.close()
        browser.close()


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--embedded", action="store_true")
    if parser.parse_args().embedded:
        from stand_profile import require_embedded
        require_embedded(os.environ["BASE_URL"].rstrip("/"))
        test_embedded_isolation()
    else:
        test_isolation()
