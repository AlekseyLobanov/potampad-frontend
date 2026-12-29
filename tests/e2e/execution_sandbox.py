"""Browser checks for the two interpreters on the disposable execution page."""
import os
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright


# Small independent programs exercise the Go runtime without interview fixtures.
GO_CONTEXT = """
package main
import ("context"; "fmt"; "time")
func main() {
    ctx, cancel := context.WithCancel(context.Background())
    cancel()
    fmt.Println(ctx.Err())
    fmt.Println(context.WithValue(context.Background(), "key", 17).Value("key"))
    expired, stop := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
    defer stop()
    fmt.Println(expired.Err())
}
"""

GO_SELECT = """
package main
import ("fmt"; "time")
func main() {
    ready := make(chan int, 1)
    ready <- 42
    value := -1
    select { case value = <-ready: default: panic("not ready") }
    fmt.Println(value)
    later := make(chan int)
    go func() { later <- 9 }()
    var ok bool
    select {
    case value, ok = <-later: // Empty receive assignment.
    case <-time.After(time.Second): panic("timeout")
    }
    fmt.Println(value, ok)
    close(later)
    select { case value, ok = <-later: ; }
    fmt.Println(value, ok)
    ready <- 5
    ü := 0
    potampadReceive0 := 8
    Outer: for i := 0; i < 1; i++ {
        select {
        case <-time.After(0):
            select { case ü /* comment */ = <-ready: default: }
            break Outer
        }
    }
    fmt.Println(ü, potampadReceive0)
    select { case <-ready: default: }
    ready <- 3
    var never chan int
    select { case value = <-ready: case ü = <-never: }
    fmt.Println(value + ü)
    ready <- 13
    select { case value = <-ready: fmt.Println(value) }
    fmt.Println(value)
}
"""

GO_SELECT_EDGE_CASES = """
package main
import "fmt"
type Flag bool
func main() {
    ready := make(chan any, 1)
    var value any
    var ok Flag
    true := "shadowed"
    ready <- 42
    select { case (value), /* comma , */ (ok) = ((<-ready)): default: panic("ready") }
    fmt.Println(value, ok, true)
    ready <- 6
    select { case (value) = (<-ready): default: panic("ready") }
    fmt.Println(value)
    ready <- 7
    var state any
    select { case value, state = <-ready: fmt.Println(value, state) }
    fmt.Println(value, state)
    ready <- 9
    select { case (_), state = (<-ready): }
    fmt.Println(state)
    ready <- 11
    select { case value, (_) = <-ready: }
    fmt.Println(value)
    ready <- 13
    select { case (_), (_) = <-ready: }
    fmt.Println(len(ready))
    close(ready)
    select { case value, ok = <-ready: }
    fmt.Println(value, ok)
    select { case (_) = (<-ready): default: panic("closed") }
    fmt.Println("closed")
}
"""

GO_PACKAGES = r"""
package main
import (
    "crypto/sha256"; "encoding/base32"; "encoding/binary"; "encoding/csv"
    "encoding/xml"; "fmt"; "hash/adler32"; "hash/crc64"; "hash/fnv"
    "html"; "index/suffixarray"; "math/cmplx"; "net/netip"; "net/url"
    "path"; "regexp/syntax"; "strings"; "text/scanner"; "text/tabwriter"; "unicode/utf16"
)
func main() {
    fmt.Printf("%x\n", sha256.Sum256([]byte("")))
    fmt.Println(base32.StdEncoding.EncodeToString([]byte("f")))
    fmt.Println(binary.BigEndian.Uint16([]byte{1, 2}))
    fmt.Println(csv.NewReader(strings.NewReader("x,y")).Read())
    data, err := xml.Marshal(23); fmt.Println(string(data), err)
    fmt.Println(adler32.Checksum(nil), crc64.Checksum(nil, crc64.MakeTable(crc64.ECMA)), fnv.New32().Sum32())
    fmt.Println(html.EscapeString("&"), suffixarray.New([]byte("aba")).Lookup([]byte("b"), 1), cmplx.Abs(6+8i))
    fmt.Println(netip.ParseAddr("127.0.0.1"))
    fmt.Println(url.QueryEscape("x y"), path.Join("a", "b"))
    fmt.Println(syntax.Parse("[ab]", syntax.Perl))
    var s scanner.Scanner; s.Init(strings.NewReader("word")); s.Scan(); fmt.Println(s.TokenText())
    var w strings.Builder; t := tabwriter.NewWriter(&w, 0, 1, 1, ' ', 0); fmt.Fprintln(t, "x\ty"); t.Flush(); fmt.Print(w.String())
    fmt.Println(utf16.Encode([]rune("😀")))
}
"""

GO_LEGACY_PACKAGES = """
package main
import (
    "bufio"; "bytes"; "container/list"; "container/ring"; "encoding"; "encoding/base64"
    "encoding/hex"; "encoding/json"; "errors"; "fmt"; "hash"; "hash/crc32"; "io"
    "maps"; "math"; "math/big"; "math/bits"; "math/rand"; "regexp"; "slices"
    "sort"; "strconv"; "strings"; "sync"; "sync/atomic"; "unicode"; "unicode/utf8"
)
func main() {
    reader := bufio.NewReader(bytes.NewBufferString("ok")); b, _ := io.ReadAll(reader); fmt.Println(string(b))
    l := list.New(); l.PushBack(3); fmt.Println(l.Len(), ring.New(2).Len())
    var e encoding.TextMarshaler; fmt.Println(e == nil, base64.StdEncoding.EncodeToString(b), hex.EncodeToString(b))
    data, _ := json.Marshal(7); fmt.Println(string(data), errors.New("test"))
    var h hash.Hash32 = crc32.NewIEEE(); fmt.Println(h.Sum32())
    fmt.Println(math.Abs(-3), big.NewInt(9).String(), bits.OnesCount(7), rand.New(rand.NewSource(1)).Intn(1))
    entries := map[string]int{"a":1}; maps.DeleteFunc(entries, func(k string, v int) bool { return v == 1 }); fmt.Println(len(entries))
    fmt.Println(regexp.MustCompile("a+").MatchString("aaa"), slices.Contains([]int{1,2}, 2))
    numbers := []int{3,1}; sort.Ints(numbers); fmt.Println(numbers, strconv.Itoa(2), strings.ToUpper("a"))
    var m sync.Mutex; m.Lock(); m.Unlock(); var n int32; fmt.Println(atomic.AddInt32(&n, 2))
    fmt.Println(unicode.IsLetter('a'), utf8.RuneCountInString("é"))
}
"""

GO_HEAP = """
package main
import ("container/heap"; "fmt"; "cmp")
type Queue []int
func (q Queue) Len() int { return len(q) }
func (q Queue) Less(i,j int) bool { return q[i]<q[j] }
func (q Queue) Swap(i,j int) { q[i],q[j]=q[j],q[i] }
func (q *Queue) Push(x interface{}) { *q=append(*q,x.(int)) }
func (q *Queue) Pop() interface{} { a:=*q; x:=a[len(a)-1]; *q=a[:len(a)-1]; return x }
func main() { q:=&Queue{4,2}; heap.Init(q); heap.Push(q,1); fmt.Println(heap.Pop(q),cmp.Compare(2,3)) }
"""

GO_SCANNER_ERROR = r'''package main
import ("fmt"; "strings"; "text/scanner")
func main() { var s scanner.Scanner; s.Init(strings.NewReader("\"oops")); s.Scan(); fmt.Println(s.ErrorCount) }
'''


def check_go_runtime(execute):
    cases = (
        (GO_CONTEXT, "context canceled\n17\ncontext deadline exceeded\n", ""),
        (GO_SELECT, "42\n9 true\n0 false\n5 8\n8\n13\n13\n", ""),
        (GO_SELECT_EDGE_CASES, "42 true shadowed\n6\n7 true\n7 true\ntrue\n11\n0\n<nil> false\nclosed\n", ""),
        (GO_PACKAGES, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\n"
         "MY======\n258\n[x y] <nil>\n<int>23</int> <nil>\n1 0 2166136261\n"
         "&amp; [1] 10\n127.0.0.1 <nil>\nx+y a/b\n[ab] <nil>\nword\nx y\n[55357 56832]\n", ""),
        (GO_LEGACY_PACKAGES, "ok\n1 2\ntrue b2s= 6f6b\n7 test\n0\n3 9 3 0\n0\ntrue true\n[1 3] 2 A\n2\ntrue 1\n", ""),
        (GO_HEAP, "1 -1\n", ""),
        (GO_SCANNER_ERROR, "1\n", "<input>:1:1: literal not terminated\n"),
    )
    for source, stdout, stderr in cases:
        result = execute(source)
        assert (result["status"], result["stdout"], result["stderr"]) == ("completed", stdout, stderr), result
    unsupported = ("net", "net/http", "os", "os/exec", "syscall", "syscall/js", "unsafe", "plugin", "io/ioutil", "path/filepath")
    for package in unsupported:
        source = f'package main\nimport ("net/url"; _ `{package}`)\nfunc main() {{}}'
        result = execute(source)
        assert result["status"] == "error" and not result["stdout"], result
        assert f'main.go:2:22: package "{package}" is unavailable in PotamPad Go (Yaegi)' in result["stderr"], result
    for alias in ("httpAlias", "."):
        result = execute(f'package main\nimport {alias} "net/http"\nfunc main() {{}}')
        assert result["status"] == "error" and 'package "net/http" is unavailable' in result["stderr"], result
    source = 'package main; import "fmt"; func main(){ch:=make(chan int); v:=0; select{case v = <-ch: default:}; fmt.Println(v, missing)}'
    result = execute(source)
    assert result["status"] == "error" and f'1:{source.index("missing") + 1}: undefined: missing' in result["stderr"], result
    source = ("package main\nimport \"fmt\"\nfunc main(){ch:=make(chan int,1);ch<-42;v:=0;var ok bool;select{case v,\n"
              "//line other.go:42\nok=<-ch:};fmt.Println(v,ok,missing)}")
    result = execute(source)
    assert result["status"] == "error" and "other.go:42: undefined: missing" in result["stderr"], result
    for directive in ("other.go:1073741824\n", "bad*/name.go:42"):
        source = ("package main\nimport \"fmt\"\nfunc main(){ch:=make(chan int,1);ch<-42;v:=0;\n"
                  f"//line {directive}\nselect{{case v=<-ch:}};fmt.Println(v)}}")
        result = execute(source)
        assert (result["status"], result["stdout"], result["stderr"]) == ("completed", "42\n", ""), result
    source = ("package main\nimport \"fmt\"\nfunc main(){ch:=make(chan int,1);ch<-42;var v string;var ok bool;select{case v,\n"
              "// some comments\nok=<-ch:};fmt.Println(v,ok)}")
    result = execute(source)
    assert result["status"] == "error" and "main.go:5:4: cannot use type int as type string in assignment" in result["stderr"], result
    # A new worker remains usable after both a rejected import and a Go error.
    result = execute('package main; import "fmt"; func main(){fmt.Println("clean")}')
    assert result["status"] == "completed" and result["stdout"] == "clean\n" and not result["stderr"], result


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
        check_go_runtime(lambda source: page.evaluate("source => window.runSandbox('go', source)", source))
        capped = page.evaluate("""source => window.runSandbox('go', source, {maxOutputBytes: 128})""",
                               GO_SCANNER_ERROR.replace('s.Scan()', 's.Filename = strings.Repeat("x", 256); s.Scan()'))
        assert capped["status"] == "output_limit" and len(capped["stderr"]) <= 128, capped
        hanging_go = page.evaluate("""() => window.runSandbox('go', 'package main; func main(){for{}}', {executionTimeoutMs: 250})""")
        assert hanging_go["status"] == "timed_out", hanging_go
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
                check_go_runtime(execute)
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
