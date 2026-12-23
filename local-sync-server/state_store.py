"""Zero-dependency shared state store for ai-tab-bridge.

Maintains a compact, atomic JSON state file plus a human-readable STATE.md
inside the target project directory so ChatGPT, Claude, Gemini, or local MCP
agents stay synchronized without wasting tokens.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

MAX_EVENTS = 100
DEFAULT_AGENTS = ("chatgpt", "claude", "gemini")


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def normalize_key(text: str) -> str:
    return re.sub(r"\s+", " ", text.strip().lower())


def slugify_id(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return slug[:48] or f"proj-{uuid.uuid4().hex[:6]}"


def _new_item_id(prefix: str = "itm") -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def _clean_list(values: Any, max_len: int = 240) -> list[str]:
    if not values:
        return []
    if isinstance(values, str):
        values = [values]
    out: list[str] = []
    seen: set[str] = set()
    for raw in values:
        if not isinstance(raw, str):
            continue
        text = re.sub(r"\s+", " ", raw.strip())[:max_len]
        key = normalize_key(text)
        if text and key not in seen:
            seen.add(key)
            out.append(text)
    return out


def make_empty_project(project_id: str, name: str) -> dict[str, Any]:
    return {
        "id": project_id,
        "name": name.strip() or "My Project",
        "seq": 0,
        "updatedAt": utc_now(),
        "solved": [],
        "inProgress": [],
        "todo": [],
        "decisions": [],
        "events": [],
        "cursors": {agent: 0 for agent in DEFAULT_AGENTS},
    }


def make_empty_state() -> dict[str, Any]:
    return {
        "version": 1,
        "activeProjectId": "default",
        "projects": {
            "default": make_empty_project("default", "My Game Project"),
        },
    }


class StateStore:
    """Thread-safe atomic state store backed by JSON + Markdown."""

    def __init__(self, project_dir: str | Path, write_markdown: bool = True) -> None:
        self.project_dir = Path(project_dir).expanduser().resolve()
        self.bridge_dir = self.project_dir / ".ai-tab-bridge"
        self.state_path = self.bridge_dir / "state.json"
        self.markdown_path = self.project_dir / "STATE.md"
        self.write_markdown = write_markdown
        self._lock = threading.RLock()
        self.bridge_dir.mkdir(parents=True, exist_ok=True)
        if not self.state_path.exists():
            self._save_unlocked(make_empty_state())

    def _atomic_write(self, path: Path, content: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(content)
            os.replace(tmp_name, path)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise

    def _load_unlocked(self) -> dict[str, Any]:
        if not self.state_path.exists():
            return make_empty_state()
        with self.state_path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        if "projects" not in data or not isinstance(data["projects"], dict) or not data["projects"]:
            return make_empty_state()
        if data.get("activeProjectId") not in data["projects"]:
            data["activeProjectId"] = next(iter(data["projects"]))
        return data

    def _save_unlocked(self, data: dict[str, Any]) -> None:
        self._atomic_write(self.state_path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")
        if self.write_markdown:
            active_id = data.get("activeProjectId")
            project = data["projects"].get(active_id)
            if project:
                self._atomic_write(self.markdown_path, render_markdown(project))

    def _get_project_unlocked(self, data: dict[str, Any], project_id: str | None) -> dict[str, Any]:
        pid = project_id or data.get("activeProjectId") or next(iter(data["projects"]))
        if pid not in data["projects"]:
            raise KeyError(f"Unknown project: {pid}")
        project = data["projects"][pid]
        project.setdefault("cursors", {agent: 0 for agent in DEFAULT_AGENTS})
        for agent in DEFAULT_AGENTS:
            project["cursors"].setdefault(agent, 0)
        return project

    def get_state(self) -> dict[str, Any]:
        with self._lock:
            return self._load_unlocked()

    def replace_state(self, incoming: dict[str, Any]) -> dict[str, Any]:
        """Replace state from a trusted local client (extension export/import)."""
        if not isinstance(incoming, dict) or not isinstance(incoming.get("projects"), dict) or not incoming["projects"]:
            raise ValueError("Invalid state payload: missing non-empty 'projects' map")
        with self._lock:
            cleaned = {
                "version": 1,
                "activeProjectId": incoming.get("activeProjectId") or next(iter(incoming["projects"])),
                "projects": incoming["projects"],
            }
            if cleaned["activeProjectId"] not in cleaned["projects"]:
                cleaned["activeProjectId"] = next(iter(cleaned["projects"]))
            self._save_unlocked(cleaned)
            return cleaned

    def create_project(self, name: str, project_id: str | None = None, activate: bool = True) -> dict[str, Any]:
        with self._lock:
            data = self._load_unlocked()
            pid = slugify_id(project_id or name)
            base = pid
            idx = 2
            while pid in data["projects"]:
                pid = f"{base}-{idx}"
                idx += 1
            project = make_empty_project(pid, name)
            data["projects"][pid] = project
            if activate:
                data["activeProjectId"] = pid
            self._save_unlocked(data)
            return data

    def set_active_project(self, project_id: str) -> dict[str, Any]:
        with self._lock:
            data = self._load_unlocked()
            if project_id not in data["projects"]:
                raise KeyError(f"Unknown project: {project_id}")
            data["activeProjectId"] = project_id
            self._save_unlocked(data)
            return data

    def apply_update(
        self,
        source: str,
        summary: str = "",
        solved: list[str] | None = None,
        in_progress: list[str] | None = None,
        todo: list[str] | None = None,
        decisions: list[str] | None = None,
        files: list[str] | None = None,
        project_id: str | None = None,
        advance_source_cursor: bool = True,
    ) -> dict[str, Any]:
        src = (source or "user").strip().lower() or "user"
        solved_list = _clean_list(solved)
        in_prog_list = _clean_list(in_progress)
        todo_list = _clean_list(todo)
        dec_list = _clean_list(decisions)
        file_list = _clean_list(files, max_len=160)
        summary_text = re.sub(r"\s+", " ", (summary or "").strip())[:300]

        if not any((summary_text, solved_list, in_prog_list, todo_list, dec_list, file_list)):
            raise ValueError("Update is empty; provide a summary or at least one state change")

        with self._lock:
            data = self._load_unlocked()
            project = self._get_project_unlocked(data, project_id)
            now = utc_now()
            seq = int(project.get("seq", 0)) + 1
            project["seq"] = seq
            project["updatedAt"] = now

            # 1. Solved items lock out duplicates and clear matching todo/inProgress items.
            solved_keys = {normalize_key(item["text"]) for item in project["solved"]}
            for text in solved_list:
                key = normalize_key(text)
                if key not in solved_keys:
                    project["solved"].insert(
                        0, {"id": _new_item_id("sol"), "text": text, "by": src, "seq": seq, "at": now}
                    )
                    solved_keys.add(key)
                project["inProgress"] = [x for x in project["inProgress"] if normalize_key(x["text"]) != key]
                project["todo"] = [x for x in project["todo"] if normalize_key(x["text"]) != key]

            # 2. In-progress items cannot silently reopen a locked solved item.
            for text in in_prog_list:
                key = normalize_key(text)
                if key in solved_keys:
                    continue
                existing = next((x for x in project["inProgress"] if normalize_key(x["text"]) == key), None)
                if existing:
                    existing["owner"] = src
                    existing["seq"] = seq
                    existing["at"] = now
                else:
                    project["inProgress"].insert(
                        0, {"id": _new_item_id("wip"), "text": text, "owner": src, "seq": seq, "at": now}
                    )
                project["todo"] = [x for x in project["todo"] if normalize_key(x["text"]) != key]

            # 3. Todo items skip anything already solved, active, or listed.
            in_prog_keys = {normalize_key(x["text"]) for x in project["inProgress"]}
            todo_keys = {normalize_key(x["text"]) for x in project["todo"]}
            for text in todo_list:
                key = normalize_key(text)
                if key in solved_keys or key in in_prog_keys or key in todo_keys:
                    continue
                project["todo"].append(
                    {"id": _new_item_id("tod"), "text": text, "by": src, "seq": seq, "at": now}
                )
                todo_keys.add(key)

            # 4. Decisions stay deduplicated.
            dec_keys = {normalize_key(x["text"]) for x in project["decisions"]}
            for text in dec_list:
                key = normalize_key(text)
                if key in dec_keys:
                    continue
                project["decisions"].append(
                    {"id": _new_item_id("dec"), "text": text, "by": src, "seq": seq, "at": now}
                )
                dec_keys.add(key)

            if not summary_text:
                parts = []
                if solved_list:
                    parts.append(f"solved {len(solved_list)}")
                if in_prog_list:
                    parts.append(f"started {len(in_prog_list)}")
                if todo_list:
                    parts.append(f"added {len(todo_list)} todo")
                if dec_list:
                    parts.append(f"added {len(dec_list)} decision")
                summary_text = ", ".join(parts) or "Updated state"

            event = {
                "seq": seq,
                "from": src,
                "summary": summary_text,
                "files": file_list,
                "solved": solved_list,
                "inProgress": in_prog_list,
                "todo": todo_list,
                "decisions": dec_list,
                "at": now,
            }
            project["events"].insert(0, event)
            project["events"] = project["events"][:MAX_EVENTS]

            if advance_source_cursor and src in DEFAULT_AGENTS:
                project["cursors"][src] = seq

            self._save_unlocked(data)
            return {"project": project, "event": event, "state": data}

    def move_item(self, item_id: str, target_bucket: str, owner: str = "user", project_id: str | None = None) -> dict[str, Any]:
        """Move an item between solved, inProgress, todo, or remove it."""
        if target_bucket not in ("solved", "inProgress", "todo", "delete"):
            raise ValueError(f"Unsupported target bucket: {target_bucket}")
        with self._lock:
            data = self._load_unlocked()
            project = self._get_project_unlocked(data, project_id)
            found_bucket = None
            found_item = None
            for bucket in ("solved", "inProgress", "todo", "decisions"):
                for item in project[bucket]:
                    if item["id"] == item_id:
                        found_bucket = bucket
                        found_item = item
                        break
                if found_item:
                    break
            if not found_item or not found_bucket:
                raise KeyError(f"Item not found: {item_id}")

            project[found_bucket] = [x for x in project[found_bucket] if x["id"] != item_id]
            seq = int(project.get("seq", 0)) + 1
            now = utc_now()
            project["seq"] = seq
            project["updatedAt"] = now

            if target_bucket != "delete":
                moved = {"id": found_item["id"], "text": found_item["text"], "seq": seq, "at": now}
                if target_bucket == "inProgress":
                    moved["owner"] = (owner or "user").strip().lower()
                else:
                    moved["by"] = (owner or "user").strip().lower()
                project[target_bucket].insert(0, moved)

            action_label = "removed" if target_bucket == "delete" else f"moved {found_bucket}→{target_bucket}"
            project["events"].insert(
                0,
                {
                    "seq": seq,
                    "from": (owner or "user").strip().lower(),
                    "summary": f"{action_label}: {found_item['text']}",
                    "files": [],
                    "solved": [found_item["text"]] if target_bucket == "solved" else [],
                    "inProgress": [found_item["text"]] if target_bucket == "inProgress" else [],
                    "todo": [found_item["text"]] if target_bucket == "todo" else [],
                    "decisions": [],
                    "at": now,
                },
            )
            project["events"] = project["events"][:MAX_EVENTS]
            self._save_unlocked(data)
            return {"project": project, "state": data}

    def ack_cursor(self, agent: str, seq: int | None = None, project_id: str | None = None) -> dict[str, Any]:
        target = (agent or "").strip().lower()
        if not target:
            raise ValueError("Agent name is required")
        with self._lock:
            data = self._load_unlocked()
            project = self._get_project_unlocked(data, project_id)
            target_seq = int(project.get("seq", 0)) if seq is None else int(seq)
            project["cursors"][target] = max(int(project["cursors"].get(target, 0)), min(target_seq, int(project["seq"])))
            self._save_unlocked(data)
            return {"project": project, "state": data}

    def get_delta(self, for_agent: str, project_id: str | None = None, full: bool = False) -> dict[str, Any]:
        target = (for_agent or "claude").strip().lower()
        with self._lock:
            data = self._load_unlocked()
            project = self._get_project_unlocked(data, project_id)
            last_seen = 0 if full else int(project["cursors"].get(target, 0))
            unread = [
                e for e in project["events"]
                if int(e["seq"]) > last_seen and e.get("from") != target
            ]
            unread.sort(key=lambda e: int(e["seq"]))
            brief = render_brief(project, target, unread_events=unread)
            return {
                "projectId": project["id"],
                "projectName": project["name"],
                "for": target,
                "cursor": last_seen,
                "latestSeq": int(project.get("seq", 0)),
                "unreadCount": len(unread),
                "unreadEvents": unread,
                "brief": brief,
            }


def render_brief(
    project: dict[str, Any],
    for_agent: str = "claude",
    unread_events: list[dict[str, Any]] | None = None,
    max_solved: int = 12,
    max_todo: int = 10,
    max_decisions: int = 8,
) -> str:
    """Build a compact, token-efficient [BRIDGE_STATE] prompt block."""
    target = (for_agent or "ai").strip().lower()
    if unread_events is None:
        last_seen = int(project.get("cursors", {}).get(target, 0))
        unread_events = [
            e for e in project.get("events", [])
            if int(e["seq"]) > last_seen and e.get("from") != target
        ]
        unread_events.sort(key=lambda e: int(e["seq"]))

    lines = [
        f"[BRIDGE_STATE project=\"{project['name']}\" for=\"{target}\" seq={project.get('seq', 0)}]",
    ]
    if unread_events:
        lines.append("NEW SINCE YOUR LAST TURN:")
        for ev in unread_events[-8:]:
            files_suffix = f" (files: {', '.join(ev['files'])})" if ev.get("files") else ""
            lines.append(f"- #{ev['seq']} [{ev['from']}] {ev['summary']}{files_suffix}")
    else:
        lines.append("NEW SINCE YOUR LAST TURN: (none)")

    solved = project.get("solved", [])[:max_solved]
    if solved:
        lines.append("SOLVED (LOCKED — DO NOT redo):")
        for item in solved:
            lines.append(f"- [x] {item['text']}")
        extra = len(project.get("solved", [])) - len(solved)
        if extra > 0:
            lines.append(f"- (+{extra} earlier solved items)")

    wip = project.get("inProgress", [])
    if wip:
        lines.append("IN_PROGRESS (respect owner locks):")
        for item in wip:
            lines.append(f"- [~] {item['text']} (owner: {item.get('owner', 'unknown')})")

    todo = project.get("todo", [])[:max_todo]
    if todo:
        lines.append("TODO:")
        for item in todo:
            lines.append(f"- [ ] {item['text']}")

    decisions = project.get("decisions", [])[:max_decisions]
    if decisions:
        lines.append("DECISIONS:")
        for item in decisions:
            lines.append(f"- {item['text']}")

    lines.append(
        "Reminder: Do NOT redo SOLVED items. End with a [SYNC_UPDATE] JSON block when making changes."
    )
    lines.append("[/BRIDGE_STATE]")
    return "\n".join(lines)


def render_markdown(project: dict[str, Any]) -> str:
    """Render a clean human-readable STATE.md for the user's project folder."""
    lines = [
        f"# {project['name']} — Shared AI State",
        "",
        f"> Auto-generated by `ai-tab-bridge` | Latest event: `#{project.get('seq', 0)}` | Updated: `{project.get('updatedAt', '')}`",
        "",
        "## SOLVED (LOCKED — DO NOT redo)",
    ]
    if project.get("solved"):
        for item in project["solved"]:
            lines.append(f"- [x] {item['text']} _(by {item.get('by', '?')}, #{item.get('seq', 0)})_")
    else:
        lines.append("- _(none yet)_")

    lines.extend(["", "## IN PROGRESS (Respect owner locks)"])
    if project.get("inProgress"):
        for item in project["inProgress"]:
            lines.append(f"- [~] {item['text']} — **owner: {item.get('owner', '?')}** _(#{item.get('seq', 0)})_")
    else:
        lines.append("- _(none)_")

    lines.extend(["", "## TODO (Next up)"])
    if project.get("todo"):
        for item in project["todo"]:
            lines.append(f"- [ ] {item['text']}")
    else:
        lines.append("- _(none)_")

    lines.extend(["", "## DECISIONS (Rules)"])
    if project.get("decisions"):
        for item in project["decisions"]:
            lines.append(f"- {item['text']}")
    else:
        lines.append("- _(none)_")

    lines.extend(["", "## RECENT UPDATES"])
    events = project.get("events", [])[:20]
    if events:
        for ev in events:
            files_suffix = f" (files: {', '.join(ev['files'])})" if ev.get("files") else ""
            lines.append(f"- `#{ev['seq']}` **[{ev['from']}]** {ev['summary']}{files_suffix}")
    else:
        lines.append("- _(no updates yet)_")

    lines.append("")
    return "\n".join(lines)
