#!/usr/bin/env python3
"""Optional zero-dependency MCP (stdio) server for ai-tab-bridge.

Exposes the exact same shared state (.ai-tab-bridge/state.json + STATE.md)
to local MCP clients such as Claude Desktop, Cursor, VS Code, or Codex CLI.

Usage:
    python3 local-sync-server/mcp_server.py --project-dir /path/to/your-game
"""

from __future__ import annotations

import argparse
import json
import sys
from typing import Any

from state_store import StateStore

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "ai-tab-bridge", "version": "1.0.0"}

TOOLS: list[dict[str, Any]] = [
    {
        "name": "get_delta_brief",
        "description": (
            "Return the compact [BRIDGE_STATE] brief containing ONLY unread updates "
            "for this AI plus locked SOLVED items, IN_PROGRESS ownership locks, TODOs, "
            "and DECISIONS. Use this first to avoid re-solving fixed bugs."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "for_agent": {
                    "type": "string",
                    "description": "Caller identity, e.g. 'claude', 'chatgpt', or 'gemini'.",
                    "default": "claude",
                },
                "full": {
                    "type": "boolean",
                    "description": "If true, ignore cursor and include recent events.",
                    "default": False,
                },
                "mark_seen": {
                    "type": "boolean",
                    "description": "If true, advance this agent's cursor after reading.",
                    "default": True,
                },
            },
        },
    },
    {
        "name": "apply_sync_update",
        "description": (
            "Record progress, solved bugs (locked), in-progress tasks (owner-locked), "
            "new todos, or project decisions in the shared state and update STATE.md."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "source": {"type": "string", "description": "e.g. 'claude', 'chatgpt', 'gemini', or 'user'."},
                "summary": {"type": "string", "description": "Short 1-line summary of what changed."},
                "solved": {"type": "array", "items": {"type": "string"}, "description": "Now-fixed items to lock."},
                "in_progress": {"type": "array", "items": {"type": "string"}, "description": "Items claimed by source."},
                "todo": {"type": "array", "items": {"type": "string"}, "description": "New follow-up items."},
                "decisions": {"type": "array", "items": {"type": "string"}, "description": "Architecture rules to remember."},
                "files": {"type": "array", "items": {"type": "string"}, "description": "Files touched."},
            },
            "required": ["source"],
        },
    },
    {
        "name": "get_state",
        "description": "Return the full JSON shared state across all projects.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "move_item",
        "description": "Move an item by ID between 'solved', 'inProgress', 'todo', or 'delete' (reopen solved items explicitly).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "item_id": {"type": "string"},
                "target_bucket": {"type": "string", "enum": ["solved", "inProgress", "todo", "delete"]},
                "owner": {"type": "string", "default": "user"},
            },
            "required": ["item_id", "target_bucket"],
        },
    },
]


def _text_result(text: str, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": text}],
        "isError": is_error,
    }


def handle_tool_call(store: StateStore, name: str, arguments: dict[str, Any] | None) -> dict[str, Any]:
    args = arguments or {}
    try:
        if name == "get_delta_brief":
            agent = str(args.get("for_agent") or "claude")
            full = bool(args.get("full", False))
            mark_seen = bool(args.get("mark_seen", True))
            delta = store.get_delta(agent, full=full)
            if mark_seen:
                store.ack_cursor(agent, seq=delta["latestSeq"])
            return _text_result(delta["brief"])

        if name == "apply_sync_update":
            res = store.apply_update(
                source=str(args.get("source") or "user"),
                summary=str(args.get("summary") or ""),
                solved=args.get("solved"),
                in_progress=args.get("in_progress"),
                todo=args.get("todo"),
                decisions=args.get("decisions"),
                files=args.get("files"),
            )
            ev = res["event"]
            return _text_result(f"Saved event #{ev['seq']} [{ev['from']}]: {ev['summary']}")

        if name == "get_state":
            return _text_result(json.dumps(store.get_state(), indent=2, ensure_ascii=False))

        if name == "move_item":
            res = store.move_item(
                item_id=str(args.get("item_id") or ""),
                target_bucket=str(args.get("target_bucket") or ""),
                owner=str(args.get("owner") or "user"),
            )
            return _text_result(f"Moved item {args.get('item_id')} -> {args.get('target_bucket')} (seq #{res['project']['seq']})")

        return _text_result(f"Unknown tool: {name}", is_error=True)
    except Exception as exc:
        return _text_result(f"Error: {exc}", is_error=True)


def handle_message(store: StateStore, message: dict[str, Any]) -> dict[str, Any] | None:
    msg_id = message.get("id")
    method = message.get("method", "")
    params = message.get("params") or {}

    if method == "notifications/initialized" or msg_id is None:
        return None

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": SERVER_INFO,
            },
        }
    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": TOOLS}}
    if method == "tools/call":
        result = handle_tool_call(store, params.get("name", ""), params.get("arguments"))
        return {"jsonrpc": "2.0", "id": msg_id, "result": result}

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Run the ai-tab-bridge stdio MCP server.")
    parser.add_argument("--project-dir", default=".", help="Project folder holding .ai-tab-bridge/state.json and STATE.md")
    parser.add_argument("--no-markdown", action="store_true", help="Disable auto-generating STATE.md")
    args = parser.parse_args()

    store = StateStore(args.project_dir, write_markdown=not args.no_markdown)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError as exc:
            response = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}}
            sys.stdout.write(json.dumps(response) + "\n")
            sys.stdout.flush()
            continue
        response = handle_message(store, msg)
        if response is not None:
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
