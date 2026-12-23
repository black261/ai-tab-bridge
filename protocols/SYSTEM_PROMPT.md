# AI Tab Bridge — Shared Sync Protocol

Paste the short prompt below once at the start of your **ChatGPT** and **Claude** chats (or click **Copy Protocol** inside the browser extension).

It costs very few tokens and prevents both AIs from re-fixing already solved bugs or overwriting each other's work.

---

## Copy-Paste Prompt

```text
We are collaborating on a single project with another AI assistant using a shared state bridge.

Rules:
1. Before suggesting changes, read any [BRIDGE_STATE] block I send you.
2. NEVER re-solve or undo items listed under "SOLVED (LOCKED)" unless I explicitly reopen them.
3. NEVER edit files/tasks listed under "IN_PROGRESS" owned by the other AI.
4. At the end of every response where you make a change, fix a bug, make a decision, or finish a task, append this compact JSON block so our shared state stays updated:

[SYNC_UPDATE]
{
  "summary": "Short 1-line description of what changed",
  "solved": ["Task or bug now fixed (include file name)"],
  "in_progress": ["Task currently being worked on"],
  "todo": ["New follow-up task discovered"],
  "files": ["path/to/changed_file"],
  "decisions": ["Key rule or architecture choice to remember"]
}
[/SYNC_UPDATE]

Keep every list empty [] if nothing applies. Keep strings short to save tokens.
```

---

## Why This Saves Tokens

Instead of pasting entire chat histories or giant code files between tabs:
- Only a compact **delta** (~150–300 tokens) is sent when switching AIs.
- Solved bugs are **locked**, so the other AI skips straight to unfinished work.
- Decisions and file ownership stay synced in one place.
