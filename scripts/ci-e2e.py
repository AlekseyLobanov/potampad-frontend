#!/usr/bin/env python3
"""Run the browser matrix against the pinned public backend on Linux."""

import argparse
from contextlib import contextmanager, ExitStack, suppress
from http.client import HTTPConnection, HTTPException
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import tarfile
import time


HOST = "127.0.0.1"
FRONTEND = Path(__file__).resolve().parents[1]
TOKEN_VAR = "POTAMPAD_E2E_ADMIN_TOKEN"


@contextmanager
def process(args, log, **kwargs):
    with log.open("wb") as output:
        child = subprocess.Popen(
            args, stdout=output, stderr=subprocess.STDOUT, start_new_session=True, **kwargs
        )
        try:
            yield child
        finally:
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGTERM)
            with suppress(subprocess.TimeoutExpired):
                child.wait(timeout=5)
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)
            child.wait()


def run(args, log, timeout, token, **kwargs):
    print(f"Running {log.stem}", flush=True)
    try:
        with process(args, log, **kwargs) as child:
            status = child.wait(timeout=timeout)
    finally:
        if log.exists():
            print(log.read_text(errors="replace").replace(token, "[redacted]"), end="", flush=True)
    return status


def wait_ready(server, vite, server_log, vite_log, base_url, port):
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        for name, child in (("backend", server), ("Vite", vite)):
            if (status := child.poll()) is not None:
                raise RuntimeError(f"{name} exited during startup (exit {status})")
        # Each marker is emitted after that process has bound its own port.
        if (b"HTTP listening" in server_log.read_bytes()
                and f"http://{HOST}:{port}/".encode() in vite_log.read_bytes()):
            conn = HTTPConnection(HOST, port, timeout=1)
            try:
                conn.request("GET", "/healthz")
                if conn.getresponse().status == 200 and server.poll() is None and vite.poll() is None:
                    return
            except (OSError, HTTPException):
                pass
            finally:
                conn.close()
        time.sleep(0.2)
    raise RuntimeError("Timed out waiting for backend health through Vite")


def reserve_ports(vite_port, backend_port):
    with socket.socket() as vite_socket, socket.socket() as backend_socket:
        vite_socket.bind((HOST, vite_port))
        backend_socket.bind((HOST, backend_port))
        return vite_socket.getsockname()[1], backend_socket.getsockname()[1]


def stand(workdir, args):
    vite_port, backend_port = reserve_ports(args.vite_port, args.backend_port)
    base_url = f"http://localhost:{vite_port}"
    token = secrets.token_hex(32)
    (workdir / "admin-token").write_text(token + "\n")
    (workdir / "config.toml").write_text(f"""
[server]
listen = "{HOST}:{backend_port}"
public_url = "{base_url}"

[database]
driver = "sqlite"
sqlite_path = "test.db"

[creation]
public_creation_enabled = true

[alias]
allow_custom = true

[admin]
token_file = "admin-token"
""")
    env = {key: value for key, value in os.environ.items() if not key.startswith("POTAMPAD_")}
    env.update(TMPDIR=str(workdir))
    server_log, vite_log = workdir / "backend.log", workdir / "vite.log"
    print(f"Chromium stand: {base_url} (SQLite)", flush=True)
    server = workdir / "potampad"
    try:
        if args.backend_source:
            source = args.backend_source.resolve()
            if subprocess.check_output(['git', '-C', source, 'status', '--porcelain', '--untracked-files=no']).strip():
                raise RuntimeError('Local backend source must have clean tracked files')
            archive = workdir / 'backend.tar'
            subprocess.run(['git', '-C', source, 'archive', '--format=tar',
                            '--output='+str(archive), 'HEAD'], check=True)
            (workdir / 'backend').mkdir()
            with tarfile.open(archive) as files:
                files.extractall(workdir / 'backend', filter='data')
            print('Local backend snapshot: '+subprocess.check_output(
                ['git', '-C', source, 'rev-parse', 'HEAD'], text=True).strip(), flush=True)
        elif run(["sh", "scripts/ci-backend.sh", workdir], workdir / 'backend-source.log',
                 90, token, cwd=FRONTEND, env=env):
            return 1
        if args.backend_source:
            # Current management pins runtime manifests in the backend registry.
            # Embed the same generated assets that this Vite instance will serve.
            if run(['npm', 'run', 'build'], workdir / 'frontend-build.log',
                   300, token, cwd=FRONTEND, env=env):
                return 1
            shutil.copytree(FRONTEND / 'dist', workdir / 'backend/internal/webui/dist', dirs_exist_ok=True)
        steps = [
            ("backend-build", ["go", "build", "-mod=readonly", *(['-tags=potampad_web'] if args.backend_source else []), "-o", server, "./cmd/potampad"],
             300, workdir / "backend", env),
            ("migration", [server, "migrate", "up", "--config", "config.toml"], 30, workdir, {}),
        ]
        if not args.backend_source:
            steps.append(("frontend-runtime", ["node", "scripts/build-runtime.mjs"], 180, FRONTEND, env))
        for name, command, timeout, cwd, command_env in steps:
            status = run(command, workdir / f"{name}.log", timeout, token, cwd=cwd, env=command_env)
            if status:
                return status

        vite_env = dict(env, POTAMPAD_BACKEND_URL=f"http://{HOST}:{backend_port}", NO_COLOR="1")
        with ExitStack() as processes:
            backend = processes.enter_context(process(
                [server, "serve", "--config", "config.toml"], server_log, cwd=workdir, env={}
            ))
            vite = processes.enter_context(process(
                ["node_modules/.bin/vite", "--host", HOST, "--port", str(vite_port), "--strictPort"],
                vite_log, cwd=FRONTEND, env=vite_env,
            ))
            wait_ready(backend, vite, server_log, vite_log, base_url, vite_port)
            return run(
                ["make", args.target, f"PYTHON={sys.executable}"], workdir / "matrix.log", 480, token,
                cwd=FRONTEND, env=dict(env, BASE_URL=base_url, **{TOKEN_VAR: token}),
            )
    except RuntimeError:
        for log in (server_log, vite_log):
            if log.exists():
                print(log.read_text(errors="replace").replace(token, "[redacted]"), file=sys.stderr)
        raise


def interrupted(signum, _frame):
    raise SystemExit(128 + signum)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", nargs="?", choices=("e2e-smoke", "e2e-public", "e2e-classroom", "e2e"), default="e2e-public")
    parser.add_argument("--backend-source", type=Path,
                        help="clean local backend Git checkout; use its committed snapshot instead of downloading the public pin")
    parser.add_argument("--vite-port", type=int, default=0)
    parser.add_argument("--backend-port", type=int, default=0)
    args = parser.parse_args()
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, interrupted)
    os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix="potampad-e2e-") as directory:
            status = stand(Path(directory), args)
    except (OSError, OverflowError, RuntimeError, subprocess.TimeoutExpired) as error:
        print(f"Chromium stand failed: {error}", file=sys.stderr)
        return 1
    return status if status >= 0 else 128 - status


if __name__ == "__main__":
    sys.exit(main())
