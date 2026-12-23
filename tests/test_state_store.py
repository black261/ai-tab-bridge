"""Tests for state_store, localhost HTTP server, and stdio MCP server."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.request import Request, urlopen

SERVER_DIR = Path(__file__).resolve().parent.parent / "local-sync-server"
sys.path.insert(0, str(SERVER_DIR))

import mcp_server  # noqa: E402
import server  # noqa: E402
from state_store import StateStore  # noqa: E402


class TestStateStore(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = StateStore(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_solved_locks_out_rework_and_clears_todo(self) -> None:
        self.store.apply_update(source="user", todo=["Fix jump bug in player.js"])
        self.store.apply_update(
            source="chatgpt",
            summary="Fixed jump cooldown",
            solved=["Fix jump bug in player.js"],
            files=["player.js"],
        )
        # Claude tries to mark the already-solved bug as in_progress or todo — must be blocked!
        self.store.apply_update(
            source="claude",
            in_progress=["Fix jump bug in player.js"],
            todo=["fix jump bug in player.js"],
            summary="Tried stale fix",
        )
        state = self.store.get_state()
        proj = state["projects"]["default"]
        self.assertEqual(len(proj["solved"]), 1)
        self.assertEqual(proj["inProgress"], [])
        self.assertEqual(proj["todo"], [])
        self.assertTrue((Path(self.tmp.name) / "STATE.md").exists())
        md = (Path(self.tmp.name) / "STATE.md").read_text(encoding="utf-8")
        self.assertIn("Fix jump bug in player.js", md)
        self.assertIn("SOLVED (LOCKED", md)

    def test_delta_cursors_only_return_unread_from_other_ai(self) -> None:
        self.store.apply_update(source="chatgpt", summary="Fixed jump", solved=["Jump bug"])
        delta_claude = self.store.get_delta("claude")
        self.assertEqual(delta_claude["unreadCount"], 1)
        self.assertIn("Fixed jump", delta_claude["brief"])
        self.assertIn("Jump bug", delta_claude["brief"])

        # ChatGPT already knows its own update.
        delta_gpt = self.store.get_delta("chatgpt")
        self.assertEqual(delta_gpt["unreadCount"], 0)

        # After Claude acknowledges, unread count resets to 0.
        self.store.ack_cursor("claude")
        self.assertEqual(self.store.get_delta("claude")["unreadCount"], 0)

        # Explicit reopen moves solved item back to todo.
        item_id = self.store.get_state()["projects"]["default"]["solved"][0]["id"]
        self.store.move_item(item_id, "todo", owner="user")
        proj = self.store.get_state()["projects"]["default"]
        self.assertEqual(proj["solved"], [])
        self.assertEqual(len(proj["todo"]), 1)

    def test_http_server_endpoints(self) -> None:
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.make_handler(self.store))
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            with urlopen(f"http://127.0.0.1:{port}/api/health") as resp:
                self.assertTrue(json.loads(resp.read())["ok"])

            req = Request(
                f"http://127.0.0.1:{port}/api/update",
                data=json.dumps(
                    {
                        "source": "chatgpt",
                        "summary": "Fixed collision jitter",
                        "solved": ["Wall collision jitter"],
                        "decisions": ["Use fixed timestep 60Hz"],
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json", "Origin": "chrome-extension://abcdef"},
                method="POST",
            )
            with urlopen(req) as resp:
                self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "chrome-extension://abcdef")
                body = json.loads(resp.read())
                self.assertEqual(body["event"]["seq"], 1)

            with urlopen(f"http://127.0.0.1:{port}/api/delta?for=claude") as resp:
                delta = json.loads(resp.read())
                self.assertEqual(delta["unreadCount"], 1)
                self.assertIn("Wall collision jitter", delta["brief"])
                self.assertIn("fixed timestep 60Hz", delta["brief"])

            with urlopen(f"http://127.0.0.1:{port}/") as resp:
                html = resp.read().decode("utf-8")
                self.assertIn("AI Tab Bridge", html)
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_mcp_stdio_handlers(self) -> None:
        init_res = mcp_server.handle_message(self.store, {"jsonrpc": "2.0", "id": 1, "method": "initialize"})
        self.assertEqual(init_res["result"]["serverInfo"]["name"], "ai-tab-bridge")

        tools_res = mcp_server.handle_message(self.store, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        names = {t["name"] for t in tools_res["result"]["tools"]}
        self.assertTrue({"get_delta_brief", "apply_sync_update", "get_state", "move_item"}.issubset(names))

        upd_res = mcp_server.handle_message(
            self.store,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "apply_sync_update",
                    "arguments": {"source": "claude", "summary": "Added enemy AI", "in_progress": ["Enemy patrol AI"]},
                },
            },
        )
        self.assertFalse(upd_res["result"]["isError"])

        brief_res = mcp_server.handle_message(
            self.store,
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "get_delta_brief", "arguments": {"for_agent": "chatgpt"}},
            },
        )
        text = brief_res["result"]["content"][0]["text"]
        self.assertIn("Added enemy AI", text)
        self.assertIn("Enemy patrol AI", text)
        # Cursor should have advanced automatically.
        self.assertEqual(self.store.get_delta("chatgpt")["unreadCount"], 0)


if __name__ == "__main__":
    unittest.main()
