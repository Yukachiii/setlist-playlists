"""HTTP routing for the local server.

/                public site (site/)       /admin/   admin tool (admin/)
/data/*          event files (data/)       /data/catalog.json   built from data/ on each request
/api/*           JSON API for the admin tool (this computer only)
"""

from __future__ import annotations

import json
import os
import re
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from . import llfans, publish, store

MAX_BODY = 20 * 1024 * 1024
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
    ".png": "image/png", ".ico": "image/x-icon", ".webp": "image/webp", ".txt": "text/plain; charset=utf-8",
}
EVENT_ROUTE = re.compile(r"^/api/events/([a-z0-9][a-z0-9-]*)$")
LLFANS_EVENT_ROUTE = re.compile(r"^/api/llfans/events/(\d+)$")


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class Handler(BaseHTTPRequestHandler):
    server_version = "SetlistLocal/1.0"
    root: Path = store.ROOT

    # ---------- plumbing ----------

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - signature from base class
        if not self.path.startswith(("/data/", "/admin/", "/lib/")):
            super().log_message(format, *args)

    def allowed_hosts(self) -> set[str]:
        port = self.server.server_address[1]
        return {f"127.0.0.1:{port}", f"localhost:{port}"}

    def check_local(self, state_changing: bool) -> None:
        """Only this computer may use the API, and only from pages this server served."""
        host = self.headers.get("Host", "")
        if host not in self.allowed_hosts():
            raise ApiError(HTTPStatus.FORBIDDEN, "このサーバーには 127.0.0.1 からアクセスしてください。")
        if state_changing and self.headers.get("Origin") != f"http://{host}":
            raise ApiError(HTTPStatus.FORBIDDEN, "管理画面からの操作ではないため拒否しました。")

    def read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "送信データのサイズが不正です。")
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSONを読み取れません。") from error
        if not isinstance(body, dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSONオブジェクトを送ってください。")
        return body

    def send(self, status: int, body: bytes, content_type: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, value: Any, status: int = HTTPStatus.OK) -> None:
        self.send(status, json.dumps(value, ensure_ascii=False).encode("utf-8"), CONTENT_TYPES[".json"])

    def handle_api(self, action) -> None:
        try:
            self.send_json(action())
        except ApiError as error:
            self.send_json({"error": str(error)}, error.status)
        except (store.StoreError, llfans.LLFansError, publish.PublishError) as error:
            self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
        except Exception as error:  # noqa: BLE001 - last resort, reported to the admin page
            self.log_error("unexpected error: %r", error)
            self.send_json({"error": f"予期しないエラーが発生しました: {error}"}, HTTPStatus.INTERNAL_SERVER_ERROR)

    # ---------- static files ----------

    def serve_file(self, base: Path, relative: str) -> None:
        target = (base / urllib.parse.unquote(relative).lstrip("/")).resolve()
        if base.resolve() not in (target, *target.parents):
            self.send(HTTPStatus.NOT_FOUND, b"Not found", CONTENT_TYPES[".txt"])
            return
        if target.is_dir():
            target = target / "index.html"
        if not target.is_file():
            self.send(HTTPStatus.NOT_FOUND, b"Not found", CONTENT_TYPES[".txt"])
            return
        content_type = CONTENT_TYPES.get(target.suffix.lower(), "application/octet-stream")
        self.send(HTTPStatus.OK, target.read_bytes(), content_type)

    def serve_static(self, path: str, query: str) -> None:
        if path == "/admin":
            self.send(HTTPStatus.FOUND, b"", CONTENT_TYPES[".txt"], {"Location": "/admin/"})
        elif path == "/" and re.search(r"(^|&)(code|error)=", query) and "state=" in query:
            # Spotify login for the admin tool returns to the site root; hand it to the admin page.
            self.send(HTTPStatus.FOUND, b"", CONTENT_TYPES[".txt"], {"Location": f"/admin/?{query}"})
        elif path == "/data/catalog.json":
            self.send_json(store.build_catalog(self.root))
        elif path.startswith("/data/"):
            self.serve_file(store.data_dir(self.root), path[len("/data/"):])
        elif path.startswith("/admin/"):
            self.serve_file(self.root / "admin", path[len("/admin/"):])
        else:
            self.serve_file(self.root / "site", path)

    # ---------- routes ----------

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        if not path.startswith("/api/"):
            self.serve_static(path, parsed.query)
            return
        query = urllib.parse.parse_qs(parsed.query)

        def action():
            self.check_local(state_changing=False)
            if path == "/api/llfans/events":
                return {"events": llfans.fetch_index(force=query.get("refresh") == ["1"])}
            if match := LLFANS_EVENT_ROUTE.fullmatch(path):
                return llfans.fetch_event(match.group(1))
            if path == "/api/publish":
                return publish.status(self.root)
            raise ApiError(HTTPStatus.NOT_FOUND, "APIが見つかりません。")

        self.handle_api(action)

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path

        def action():
            self.check_local(state_changing=True)
            if path == "/api/events":
                return store.create_event(self.read_json().get("event"), self.root)
            if path == "/api/publish":
                return publish.publish(self.root)
            raise ApiError(HTTPStatus.NOT_FOUND, "APIが見つかりません。")

        self.handle_api(action)

    def do_PUT(self) -> None:
        path = urllib.parse.urlparse(self.path).path

        def action():
            self.check_local(state_changing=True)
            if match := EVENT_ROUTE.fullmatch(path):
                return store.save_event(self.read_json().get("event"), previous_id=match.group(1), root=self.root)
            if path == "/api/spotify-choices":
                return {"changed": store.save_choices(self.read_json().get("choices"), self.root)}
            raise ApiError(HTTPStatus.NOT_FOUND, "APIが見つかりません。")

        self.handle_api(action)

    def do_DELETE(self) -> None:
        path = urllib.parse.urlparse(self.path).path

        def action():
            self.check_local(state_changing=True)
            if match := EVENT_ROUTE.fullmatch(path):
                if not store.delete_event(match.group(1), self.root):
                    raise ApiError(HTTPStatus.NOT_FOUND, "そのイベントは見つかりません。")
                return {"deleted": match.group(1)}
            raise ApiError(HTTPStatus.NOT_FOUND, "APIが見つかりません。")

        self.handle_api(action)


class LocalServer(ThreadingHTTPServer):
    # On Windows SO_REUSEADDR lets two servers share a port silently; fail loudly instead.
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


def make_server(bind: str, port: int, root: Path = store.ROOT) -> LocalServer:
    handler = type("BoundHandler", (Handler,), {"root": root})
    return LocalServer((bind, port), handler)
