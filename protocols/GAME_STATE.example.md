# Game State — Example Project

> Updated by `ai-tab-bridge`. Last event: `#4` by `chatgpt`

## SOLVED (LOCKED — DO NOT redo)
- [x] Player double-jump trigger bug in `player.js` (added grounded cooldown)
- [x] Main menu audio clipping on restart in `audio.js`

## IN PROGRESS (Respect owner locks)
- [~] Enemy patrol AI (`enemy_ai.js`) — **owner: claude**

## TODO (Next up)
- [ ] Add checkpoint save system
- [ ] Fix mobile touch button scaling

## DECISIONS (Rules)
- Canvas resolution is fixed at 1280x720 with responsive CSS scaling.
- Keep physics logic in `physics.js`; do not mix into rendering files.

## RECENT UPDATES (Delta Log)
- `#4` **[chatgpt]** Fixed double-jump cooldown bug in `player.js` (files: `player.js`)
- `#3` **[claude]** Started enemy patrol waypoint state machine (files: `enemy_ai.js`)
- `#2` **[chatgpt]** Fixed main menu audio clipping on scene restart (files: `audio.js`)
- `#1` **[user]** Initialized project rules and game task list
