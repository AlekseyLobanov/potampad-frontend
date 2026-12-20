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


if __name__ == "__main__":
    test_isolation()
