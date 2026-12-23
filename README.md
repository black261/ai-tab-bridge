# AI Tab Bridge

**100% free shared state & low-token delta memory for collaborating across ChatGPT, Claude, and Gemini browser tabs — no paid APIs, no subscriptions, no cloud accounts.**

---

## The Problem

When you build a game (or any project) using **multiple free AI web chats** (like `chatgpt.com` + `claude.ai`):
1. You fix a bug with **ChatGPT**.
2. You switch to **Claude**.
3. Claude's memory is stale — so it **tries to re-solve the bug ChatGPT already fixed** or overwrites your new code.
4. Pasting entire chat histories back and forth wastes huge amounts of tokens and hits free limits fast.

## How AI Tab Bridge Fixes It

Instead of syncing giant chat transcripts, **AI Tab Bridge** keeps **one tiny shared state** (~150–300 tokens) outside both AIs:

- **`SOLVED (LOCKED)`** — Prevents the other AI from re-fixing bugs that are already done.
- **`IN_PROGRESS (Owner Lock)`** — Prevents both AIs from editing the same task/file at once.
- **`TODO` & `DECISIONS`** — Keeps upcoming tasks and project rules aligned.
- **Monotonic Delta Cursors** — Each AI only receives **new updates since its last turn**, not the whole history.

> **Why not MCP-only?** Claude Free allows 1 custom remote MCP connector, but ChatGPT Free does not allow custom remote MCP servers on the web. **AI Tab Bridge solves this for 100% free users** by working directly inside the browser (plus optional local server & MCP modes for power users!).

---

## Choose Your Mode (All Free, Zero Dependencies)

### Mode 1: Chrome / Edge / Brave Extension Only *(30-second setup, no Python)*
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the [`extension/`](extension/) folder.
4. Open **ChatGPT** and **Claude** in separate tabs — you'll see a small **Bridge** pill in the bottom-right corner.
5. Click **Copy Protocol Prompt** and paste it once into each chat so both AIs learn to emit compact `[SYNC_UPDATE]` blocks.
6. Use:
   - **Capture Reply Update** → saves the AI's structured update to shared memory (with a preview before saving).
   - **Inject Sync Brief** → inserts only the compact delta (`[BRIDGE_STATE]`) into the other AI's chat box (and copies to clipboard as a backup if a site redesigns its input box).

### Mode 2: Extension + Local Sync Server & Live Dashboard *(Optional, writes `STATE.md`)*
Keep your shared state directly inside your game folder as a readable `STATE.md` file and watch both AIs in a live local dashboard (`http://127.0.0.1:8765`):

```bash
python3 local-sync-server/server.py --project-dir /path/to/your-game --port 8765
```

Then open the extension popup → **Settings**:
- Enable **Sync with optional local Python server**
- Click **Test**
- (Optional) Click **Push Local Storage → Server** to move existing standalone tasks into `STATE.md`

No `pip install` needed — uses Python 3 standard library only! Binds strictly to `127.0.0.1`.

### Mode 3: Optional Local MCP Server *(For Claude Desktop, Cursor, VS Code, Codex CLI)*
The repo also includes a zero-dependency stdio MCP server exposing the exact same `.ai-tab-bridge/state.json` and `STATE.md`:

```json
{
  "mcpServers": {
    "ai-tab-bridge": {
      "command": "python3",
      "args": [
        "/absolute/path/to/ai-tab-bridge/local-sync-server/mcp_server.py",
        "--project-dir",
        "/absolute/path/to/your-game"
      ]
    }
  }
}
```

Available MCP tools:
- `get_delta_brief` — returns only unread updates + locked solved items
- `apply_sync_update` — records progress, locks solved items, updates `STATE.md`
- `get_state` — returns full JSON state
- `move_item` — moves/reopens items explicitly

---

## Repository Structure

```text
ai-tab-bridge/
├── extension/                 # Manifest V3 extension (works standalone, zero build step)
│   ├── manifest.json
│   ├── shared.js              # Universal reducer, [SYNC_UPDATE] parser, delta formatter
│   ├── background.js          # Service worker (local storage or local-server sync)
│   ├── content.js / .css      # Floating sync pill + drawer on ChatGPT, Claude, Gemini
│   ├── popup.html / .css / .js# State board, manual paste, delta preview, settings
│   └── icons/
├── local-sync-server/         # Zero-dependency Python 3 stdlib backend
│   ├── state_store.py         # Atomic JSON + STATE.md store with cursor tracking
│   ├── server.py              # Localhost REST API & dashboard host (127.0.0.1 only)
│   ├── dashboard.html         # Live local web dashboard
│   └── mcp_server.py          # Optional stdio MCP server
├── docs/
│   └── BLUEPRINT.md           # Full system blueprint, diagrams, schema & API reference
├── protocols/
│   ├── SYSTEM_PROMPT.md       # Copy-paste instruction for ChatGPT & Claude
│   └── GAME_STATE.example.md  # Example compact game state file
└── tests/
    ├── test_state_store.py    # Python unit, HTTP API, and MCP tests
    └── test_shared_js.mjs     # Node unit tests for extension logic
```

Want a visual walkthrough of how everything fits together? Read the full [System Blueprint](docs/BLUEPRINT.md).

---

## Running Tests

```bash
python3 -m unittest discover -s tests -v
node --test tests/test_shared_js.mjs
```

---

## Design & Safety Choices

- **100% Free & Local-First:** Everything stays in your browser storage or your local project folder.
- **No Unwanted Infinite Loops:** Does *not* auto-submit prompts or spam free usage caps. Auto-capture is opt-in and only saves structured `[SYNC_UPDATE]` blocks.
- **DOM-Change Resilient:** Multiple fallback input selectors + automatic clipboard backup so a ChatGPT/Claude UI update never breaks your workflow.
- **Explicit Reopen Lock:** Once an item is marked `SOLVED`, an incoming `in_progress` or `todo` update will *not* silently reopen it — only an explicit user `Reopen` action does.

## License

[MIT](LICENSE)
