#!/usr/bin/env python3
"""Zero-dependency local HTTP sync server & dashboard for ai-tab-bridge.

Usage:
    python3 local-sync-server/server.py --project-dir /path/to/your-game --port 8765

Binds strictly to 127.0.0.1 for local safety.
"""

from __future__ import annotations

import argparse
import json
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from state_store import StateStore

DASHBOARD_PATH = Path(__file__).parent / "dashboard.html"


def _is_allowed_origin(origin: str) -> bool:
    if not origin:
        return False
    return (
        origin.startswith("http://127.0.0.1")
        or origin.startswith("http://localhost")
        or origin.startswith("chrome-extension://")
        or origin.startswith("moz-extension://")
    )


def make_handler(store: StateStore):
    class BridgeHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args) -> None:
            sys.stderr.write(f"[ai-tab-bridge] {fmt % args}\n")

        def _send_cors(self) -> None:
            origin = self.headers.get("Origin", "")
            if _is_allowed_origin(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _send_json(self, status: int, payload: dict) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_html(self, html: str) -> None:
            body = html.encode("utf-8")
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _read_json(self) -> dict:
            length = int(self.headers.get("Content-Length") or "0")
            if length > 2_000_000:
                raise ValueError("Payload too large (max 2MB)")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors()
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            qs = parse_qs(parsed.query)
            try:
                if path in ("/", "/dashboard", "/index.html"):
                    self._send_html(DASHBOARD_PATH.read_text(encoding="utf-8"))
                    return
                if path == "/api/health":
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "projectDir": str(store.project_dir),
                            "markdownPath": str(store.markdown_path),
                        },
                    )
                    return
                if path == "/api/state":
                    self._send_json(HTTPStatus.OK, store.get_state())
                    return
                if path == "/api/delta":
                    agent = (qs.get("for") or ["claude"])[0]
                    project_id = (qs.get("projectId") or [None])[0]
                    full = (qs.get("full") or ["0"])[0] in ("1", "true", "yes")
                    self._send_json(HTTPStatus.OK, store.get_delta(agent, project_id=project_id, full=full))
                    return
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Not found: {path}"})
            except KeyError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path
            try:
                body = self._read_json()
                if path == "/api/update":
                    result = store.apply_update(
                        source=body.get("source", "user"),
                        summary=body.get("summary", ""),
                        solved=body.get("solved"),
                        in_progress=body.get("inProgress") or body.get("in_progress"),
                        todo=body.get("todo"),
                        decisions=body.get("decisions"),
                        files=body.get("files"),
                        project_id=body.get("projectId"),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return
                if path == "/api/ack":
                    result = store.ack_cursor(
                        agent=body.get("agent", ""),
                        seq=body.get("seq"),
                        project_id=body.get("projectId"),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return
                if path == "/api/item/move":
                    result = store.move_item(
                        item_id=body.get("itemId", ""),
                        target_bucket=body.get("targetBucket", ""),
                        owner=body.get("owner", "user"),
                        project_id=body.get("projectId"),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return
                if path == "/api/projects":
                    result = store.create_project(
                        name=body.get("name", ""),
                        project_id=body.get("id"),
                        activate=bool(body.get("activate", True)),
                    )
                    self._send_json(HTTPStatus.OK, result)
                    return
                if path == "/api/projects/active":
                    result = store.set_active_project(body.get("projectId", ""))
                    self._send_json(HTTPStatus.OK, result)
                    return
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Not found: {path}"})
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except KeyError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

        def do_PUT(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path != "/api/state":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": f"Not found: {parsed.path}"})
                return
            try:
                body = self._read_json()
                saved = store.replace_state(body)
                self._send_json(HTTPStatus.OK, saved)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except Exception as exc:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(exc)})

    return BridgeHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the local ai-tab-bridge sync server & dashboard.")
    parser.add_argument(
        "--project-dir",
        default=".",
        help="Folder where STATE.md and .ai-tab-bridge/state.json will be stored (default: current directory)",
    )
    parser.add_argument("--port", type=int, default=8765, help="Port on 127.0.0.1 (default: 8765)")
    parser.add_argument("--no-markdown", action="store_true", help="Disable auto-generating STATE.md")
    args = parser.parse_args()

    store = StateStore(args.project_dir, write_markdown=not args.no_markdown)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(store))
    print(f"ai-tab-bridge dashboard: http://127.0.0.1:{args.port}")
    print(f"Project dir:             {store.project_dir}")
    print(f"Shared state JSON:       {store.state_path}")
    if not args.no_markdown:
        print(f"Readable markdown:       {store.markdown_path}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
