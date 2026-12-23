# AI Tab Bridge — Complete System Blueprint

A plain-English + technical blueprint you can use to explain **how `ai-tab-bridge` works**, **why it saves tokens**, and **what every single file in the repo does**.

---

## 1. How to Explain It in 30 Seconds

> When you build a game with **both ChatGPT and Claude** (or Gemini), each AI keeps its own separate memory. When ChatGPT fixes Bug A, Claude doesn't know—so Claude wastes tokens trying to fix Bug A all over again or overwrites ChatGPT's work.
>
> **AI Tab Bridge** puts **one tiny shared scoreboard (~150–300 tokens)** *outside* all the AIs. Every time one AI makes progress, it outputs a small `[SYNC_UPDATE]` JSON summary. When you switch to the other AI, the extension sends **only what changed since its last turn** plus a **locked list of already-solved bugs**.
>
> It is **100% free**, requires **no API keys or paid plans**, and works on **ChatGPT Free, Claude Free, and Gemini** browser tabs.

---

## 2. System Architecture

```mermaid
flowchart LR
    subgraph Browser["Browser Tabs (Free Web Plans)"]
        GPT["ChatGPT Tab"]
        CLD["Claude Tab"]
        GEM["Gemini Tab"]
        CS["content.js (Floating Bridge Pill)"]
    end

    subgraph Ext["Chrome Extension (Standalone Mode 1)"]
        BG["background.js (Service Worker)"]
        SH["shared.js (Rules + Parser + Delta)"]
        POP["popup.html / popup.js (Control Panel)"]
        STORE[("chrome.storage.local")]
    end

    subgraph Local["Optional Local Server (Mode 2 & 3)"]
        SRV["server.py (127.0.0.1:8765)"]
        DASH["dashboard.html (Live Board)"]
        SS["state_store.py (Atomic Writer)"]
        MCP["mcp_server.py (stdio MCP)"]
        DISK[(".ai-tab-bridge/state.json + STATE.md")]
    end

    IDE["Desktop / IDE AI Tools (Cursor, Claude Desktop, Codex)"]

    GPT <--> CS
    CLD <--> CS
    GEM <--> CS
    CS <--> BG
    POP <--> BG
    BG --- SH
    BG <--> STORE
    BG -. "Optional HTTP Sync" .-> SRV
    DASH <--> SRV
    SRV --- SS
    MCP --- SS
    SS <--> DISK
    IDE <--> MCP
```

**Why this dual-layer design matters:**
- **Claude Free** supports 1 custom remote MCP connector, but **ChatGPT Free** does not allow custom remote MCP servers on the web.
- By making the **browser extension work standalone**, *everyone* gets shared memory for free in 30 seconds.
- Adding the **optional Python server** writes a real `STATE.md` file inside your game folder, and adding the **optional MCP server** connects desktop/IDE coding tools to that exact same file.

---

## 3. How One Turn Works (Step-by-Step)

```mermaid
sequenceDiagram
    participant U as You
    participant G as ChatGPT Tab
    participant E as AI Tab Bridge
    participant C as Claude Tab

    U->>G: Fix player double-jump bug
    G-->>U: Fix + [SYNC_UPDATE] JSON block
    U->>E: Click "Capture Reply Update" then Save
    Note over E: Assigns seq #1<br/>Moves bug to SOLVED (LOCKED)<br/>Advances chatgpt cursor -> 1<br/>Leaves claude cursor -> 0
    U->>C: Switch to Claude tab (pill shows "1 new")
    U->>E: Click "Inject Sync Brief"
    E->>C: Inserts compact [BRIDGE_STATE] (~150 tokens)
    Note over E: Advances claude cursor -> 1
    U->>C: Now build enemy patrol AI
    C-->>U: Skips solved jump bug, works on enemy AI
```

---

## 4. The 4 Core Mechanics (The "Secret Sauce")

| Mechanic | What It Does | Problem It Solves |
| :--- | :--- | :--- |
| **`SOLVED` Lock** | Once an item is marked solved, incoming `in_progress` or `todo` updates with the same text (case-insensitive) are **ignored**. Only an explicit user `Reopen` unlocks it. | Stops Claude from accidentally reopening or re-fixing a bug ChatGPT already solved. |
| **`IN_PROGRESS` Owner Lock** | Tracks which AI owns each active task (`owner: "chatgpt"` or `"claude"`). | Stops both AIs from editing the same file/feature at the same time. |
| **Monotonic Event IDs + Per-AI Cursors** | Every change increments `seq` (`1, 2, 3...`). Each AI has its own `cursor` (`last_seen_seq`). When an AI sends an update, only *its own* cursor advances—the other AIs stay behind so their pill shows `N new`. | Guarantees each AI receives **only new updates**, never repeats its own message, and never misses a change. |
| **Delta Brief Compression** | Generates a compact `[BRIDGE_STATE]` block capped to the latest 8 unread events, 12 solved items, 10 todos, and 8 decisions (with the last 100 events retained in JSON). | Uses **~150–300 tokens** instead of pasting thousands of tokens of chat history. |

---

## 5. Wire Formats & Data Schema

### A. What the AI Outputs (`[SYNC_UPDATE]`)
Taught once per chat via `protocols/SYSTEM_PROMPT.md`:

```text
[SYNC_UPDATE]
{
  "summary": "Fixed double-jump cooldown in player.js",
  "solved": ["Player double-jump bug in player.js"],
  "in_progress": [],
  "todo": ["Add coyote time"],
  "files": ["player.js"],
  "decisions": ["Keep gravity at 980"]
}
[/SYNC_UPDATE]
```

### B. What the Bridge Sends to the Other AI (`[BRIDGE_STATE]`)
Generated dynamically by `renderBrief()` / `render_brief()`:

```text
[BRIDGE_STATE project="My Game Project" for="claude" seq=4]
NEW SINCE YOUR LAST TURN:
- #4 [chatgpt] Fixed double-jump cooldown in player.js (files: player.js)
SOLVED (LOCKED — DO NOT redo):
- [x] Player double-jump bug in player.js
IN_PROGRESS (respect owner locks):
- [~] Enemy patrol AI (owner: claude)
TODO:
- [ ] Add checkpoint save system
DECISIONS:
- Keep gravity at 980
Reminder: Do NOT redo SOLVED items. End with a [SYNC_UPDATE] JSON block when making changes.
[/BRIDGE_STATE]
```

### C. Canonical Storage Schema (`chrome.storage.local` and `.ai-tab-bridge/state.json`)
Both JavaScript (`extension/shared.js`) and Python (`local-sync-server/state_store.py`) use the **exact same JSON shape**:

```json
{
  "version": 1,
  "activeProjectId": "default",
  "projects": {
    "default": {
      "id": "default",
      "name": "My Game Project",
      "seq": 4,
      "updatedAt": "2026-12-23T18:30:00Z",
      "solved": [
        { "id": "sol_a1b2c3d4", "text": "Player double-jump bug", "by": "chatgpt", "seq": 4, "at": "..." }
      ],
      "inProgress": [
        { "id": "wip_e5f6g7h8", "text": "Enemy patrol AI", "owner": "claude", "seq": 3, "at": "..." }
      ],
      "todo": [
        { "id": "tod_11223344", "text": "Add checkpoint save system", "by": "user", "seq": 1, "at": "..." }
      ],
      "decisions": [
        { "id": "dec_55667788", "text": "Keep gravity at 980", "by": "chatgpt", "seq": 4, "at": "..." }
      ],
      "events": [
        { "seq": 4, "from": "chatgpt", "summary": "...", "files": ["player.js"], "solved": [], "inProgress": [], "todo": [], "decisions": [], "at": "..." }
      ],
      "cursors": { "chatgpt": 4, "claude": 3, "gemini": 0 }
    }
  }
}
```

---

## 6. The 3 Free Operating Modes

| Mode | Requirements | Where State Lives | Best For |
| :--- | :--- | :--- | :--- |
| **Mode 1: Extension-Only** | Chrome / Edge / Brave only | `chrome.storage.local` | Beginners using free ChatGPT/Claude browser tabs (30-sec setup). |
| **Mode 2: Extension + Local Server** | Browser + Python 3.9+ | `.ai-tab-bridge/state.json` + auto-generated `STATE.md` | Game devs who want `STATE.md` in their project folder + live web dashboard (`http://127.0.0.1:8765`). |
| **Mode 3: Local MCP Server** | Python 3.9+ + MCP client | Same `.ai-tab-bridge/state.json` + `STATE.md` | Connecting Claude Desktop, Cursor, VS Code, or Codex CLI to the same memory. |

---

## 7. Complete File-by-File Map (All 22 Repo Files)

```text
ai-tab-bridge/
├── README.md                      # Setup guide for all 3 modes, architecture overview, tests
├── LICENSE                        # MIT open-source license
├── .gitignore                     # Ignores Python cache, .ai-tab-bridge/, local runtime state
│
├── protocols/                     # Prompt & state templates shared with users/AIs
│   ├── SYSTEM_PROMPT.md           # Copy-paste instruction teaching AIs the [SYNC_UPDATE] format
│   └── GAME_STATE.example.md      # Example compact STATE.md for a game project
│
├── extension/                     # Manifest V3 Chrome/Edge/Brave extension (no build step)
│   ├── manifest.json              # Permissions (storage, clipboardWrite) + target AI/localhost hosts
│   ├── shared.js                  # Universal engine: state reducer, lock rules, parser, delta brief builder
│   ├── background.js              # Service worker: routes messages, switches local storage <-> server.py
│   ├── content.js                 # Detects ChatGPT/Claude/Gemini tab, floating pill, capture & inject logic
│   ├── content.css                # Styling for floating bottom-right pill and expandable drawer
│   ├── popup.html                 # 3-tab toolbar popup: State Board, Copy / Sync, Settings
│   ├── popup.css                  # Dark-theme styling for toolbar popup
│   ├── popup.js                   # Popup controller: add/solve/reopen/delete items, manual paste, server test
│   └── icons/
│       ├── icon16.png             # Toolbar icon (16×16)
│       ├── icon48.png             # Extensions page icon (48×48)
│       └── icon128.png            # Store / manifest icon (128×128)
│
├── local-sync-server/             # Optional zero-dependency Python 3 stdlib backend
│   ├── state_store.py             # Thread-safe atomic JSON + STATE.md store, cursors, brief renderer
│   ├── server.py                  # Localhost HTTP REST API + CORS + serves dashboard (127.0.0.1 only)
│   ├── dashboard.html             # Live auto-refreshing web UI (every 3s) to view/edit/copy briefs
│   └── mcp_server.py              # Optional JSON-RPC 2.0 stdio MCP server exposing the same store
│
└── tests/                         # Automated verification (no third-party test packages)
    ├── test_state_store.py        # Python unittest: lock rules, cursors, HTTP API, CORS, MCP tools
    └── test_shared_js.mjs         # Node test: [SYNC_UPDATE] parsing, invalid JSON, lock & delta logic
```

### Quick notes on key files
- **`extension/shared.js`**: Written with a tiny UMD wrapper (`globalThis.BridgeShared` + `module.exports`) so the *exact same file* runs in content scripts, the background service worker (`importScripts`), the popup (`<script>`), and Node.js tests without a bundler.
- **`extension/content.js`**: Uses **multiple fallback selectors** for each site's chat input and assistant messages. Even if ChatGPT or Claude redesigns their page tomorrow, **Inject Sync Brief** automatically copies the brief to your clipboard so your workflow never breaks. Uses `textContent` (never unsafe `innerHTML`) for AI-generated strings.
- **`extension/background.js`**: Abstracts storage behind one message router (`GET_STATE`, `GET_DELTA`, `APPLY_UPDATE`, `ACK_CURSOR`, `MOVE_ITEM`, `CREATE_PROJECT`, `SET_ACTIVE_PROJECT`, `CHECK_SERVER`, `PUSH_LOCAL_TO_SERVER`). Switching from standalone to local Python server is just a toggle.
- **`local-sync-server/state_store.py`**: Uses atomic writes (`tempfile` + `os.replace`) and a `threading.RLock`, so `state.json` and `STATE.md` never get corrupted even if the dashboard and extension hit the server at the same instant.

---

## 8. API & MCP Reference

### Local HTTP API (`server.py` on `http://127.0.0.1:8765`)
| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/` | Serves the live `dashboard.html` board |
| `GET` | `/api/health` | Confirms server is up + returns `projectDir` and `STATE.md` path |
| `GET` | `/api/state` | Returns full JSON state for all projects |
| `GET` | `/api/delta?for=claude&full=0` | Returns unread events + compact `[BRIDGE_STATE]` brief |
| `POST` | `/api/update` | Applies an update (`source`, `summary`, `solved`, `inProgress`, `todo`, `decisions`, `files`) |
| `POST` | `/api/ack` | Advances an AI's cursor (`agent`, optional `seq`) |
| `POST` | `/api/item/move` | Moves an item between `solved`, `inProgress`, `todo`, or `delete` |
| `POST` | `/api/projects` | Creates a new project |
| `POST` | `/api/projects/active` | Switches active project |
| `PUT` | `/api/state` | Replaces state (used by **Push Local Storage → Server**) |

### Optional MCP Tools (`mcp_server.py` over stdio)
| Tool | Purpose |
| :--- | :--- |
| `get_delta_brief` | Reads compact unread `[BRIDGE_STATE]` brief (can auto-advance caller cursor) |
| `apply_sync_update` | Saves progress, locks solved items, updates `STATE.md` |
| `get_state` | Returns full JSON state across projects |
| `move_item` | Moves/reopens/deletes an item by ID |

---

## 9. Safety, Privacy & Reliability Decisions

- **Local-first only:** `server.py` binds strictly to `127.0.0.1` (never `0.0.0.0`). Nothing leaves your machine except what you choose to paste into your AI chats.
- **Strict CORS allowlist:** Only accepts `http://127.0.0.1`, `http://localhost`, `chrome-extension://`, and `moz-extension://`.
- **No infinite loops:** The extension never auto-submits prompts. Even **Auto-capture** is opt-in (off by default) and deduplicates updates via hashing so you never accidentally burn free message limits.
- **No XSS from AI replies:** Both `dashboard.html`, `content.js`, and `popup.js` render dynamic text safely via `textContent`.
- **Zero dependency bloat:** Pure HTML/CSS/JS + Python 3 standard library—no `npm install`, no `pip install`, no broken build scripts for contributors.

---

## 10. Easy Future Ideas for You & Your Friend to Add

If you publish this repo and want v1.1 / v2 ideas:
1. **Export / Import JSON button** inside the extension popup for backing up or sharing a game's `state.json` with a teammate.
2. **Per-project protocol templates** (Unity, Godot, Unreal, Phaser, Python/Pygame presets).
3. **File diff snippet attachment** in `local-sync-server` (attach only changed lines from `git diff --stat` / short diff).
4. **Firefox packaging** (manifest tweaks for `browser_specific_settings`).
5. **More AI site adapters** (DeepSeek, Perplexity, Grok — just add a domain to `manifest.json` and 3 lines to `SELECTORS` in `content.js`).
