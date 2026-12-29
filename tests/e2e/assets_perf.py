"""Measure gzip sizes of JS/CSS actually requested on the production home page."""
import gzip
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from stand_profile import require_embedded
from river import need


def main():
    base = need("BASE_URL").rstrip("/")
    require_embedded(base)
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page()
        resources = {}
        def record(response):
            path = urlsplit(response.url).path
            if response.url.startswith(base + "/assets/") and path.endswith((".js", ".css")):
                assert response.ok, f"Asset HTTP {response.status}"
                resources[path] = len(gzip.compress(response.body(), mtime=0))
        page.on("response", record)
        with page.expect_response(lambda r: r.url == base + "/api/v1/capabilities") as capabilities:
            page.goto(base, wait_until="networkidle")
        assert capabilities.value.ok
        expect(page.get_by_label("Display name", exact=True)).to_be_visible()
        assert resources and any(path.endswith(".js") for path in resources)
        dist = Path(os.environ.get("PERF_DIST_DIR", Path(__file__).resolve().parents[2] / "dist"))
        bundle = {"/assets/" + path.name: len(gzip.compress(path.read_bytes(), mtime=0))
                  for path in (dist / "assets").iterdir() if path.suffix in (".js", ".css")}
        assert all(bundle.get(path) == size for path, size in resources.items()), "Production dist does not match served assets"
        runtime = dist / "runtime"
        assert (runtime / "manifest.json").is_file(), "Production runtime manifest missing"
        lazy_bytes = sum(size for path, size in bundle.items() if path not in resources)
        runtime_bytes = sum(path.stat().st_size for path in runtime.rglob("*") if path.is_file())
        print(json.dumps({"scenario": "assets/initial", "unit": "bytes", "n": 1, "warmup": 0,
                          "correct": True, "samples": [sum(resources.values())], "resource_count": len(resources),
                          "js_bytes": sum(v for p,v in resources.items() if p.endswith(".js")),
                          "css_bytes": sum(v for p,v in resources.items() if p.endswith(".css")),
                          "lazy_js_css_gzip_bytes": lazy_bytes, "runtime_bundle_bytes": runtime_bytes}))
        browser.close()


if __name__ == "__main__":
    main()
