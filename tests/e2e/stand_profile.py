"""Preconditions for benchmarks and tests of the embedded production bundle."""
from urllib.request import urlopen


def require_embedded(base):
    if not __debug__:
        raise RuntimeError("Performance tests require Python assertions; run without -O or PYTHONOPTIMIZE")
    with urlopen(base.rstrip("/") + "/", timeout=10) as response:
        html = response.read().decode("utf-8")
        assert response.status == 200 and response.headers.get("Cache-Control") == "no-store", (
            "Profile requires the backend-served embedded production application"
        )
        assert '/assets/' in html and '/@vite/client' not in html, "Profile requires the production build"
    with urlopen(base.rstrip("/") + "/runtime/manifest.json", timeout=10) as response:
        assert response.status == 200, "Embedded runtime manifest is unavailable"
