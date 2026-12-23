import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const BridgeShared = require("../extension/shared.js");

test("parseSyncUpdate extracts latest fenced JSON block", () => {
  const reply = `
Sure, I fixed that!
[SYNC_UPDATE]
\`\`\`json
{
  "summary": "Fixed player jump",
  "solved": ["Double-jump bug in player.js"],
  "in_progress": [],
  "todo": ["Add coyote time"],
  "files": ["player.js"],
  "decisions": ["Keep gravity at 980"]
}
\`\`\`
[/SYNC_UPDATE]
`;
  const parsed = BridgeShared.parseSyncUpdate(reply);
  assert.ok(parsed);
  assert.equal(parsed.summary, "Fixed player jump");
  assert.deepEqual(parsed.solved, ["Double-jump bug in player.js"]);
  assert.deepEqual(parsed.todo, ["Add coyote time"]);
  assert.deepEqual(parsed.files, ["player.js"]);
});

test("parseSyncUpdate returns null when invalid JSON", () => {
  assert.equal(BridgeShared.parseSyncUpdate("[SYNC_UPDATE]{not json}[/SYNC_UPDATE]"), null);
  assert.equal(BridgeShared.parseSyncUpdate("No tags here"), null);
});

test("solved items stay locked and generate compact unread delta for other AI", () => {
  let state = BridgeShared.makeEmptyState();
  state = BridgeShared.applyUpdateToState(state, {
    source: "user",
    todo: ["Double-jump bug"],
  }).state;

  state = BridgeShared.applyUpdateToState(state, {
    source: "chatgpt",
    summary: "Fixed double-jump cooldown",
    solved: ["Double-jump bug"],
    files: ["player.js"],
  }).state;

  // Stale Claude update trying to mark solved bug as in_progress is ignored for solved lock.
  state = BridgeShared.applyUpdateToState(state, {
    source: "claude",
    summary: "Stale check",
    in_progress: ["double-jump bug"],
  }).state;

  const proj = state.projects.default;
  assert.equal(proj.solved.length, 1);
  assert.equal(proj.inProgress.length, 0);
  assert.equal(proj.todo.length, 0);

  const gptDelta = BridgeShared.getDeltaFromState(state, "chatgpt");
  assert.equal(gptDelta.unreadCount, 1); // sees claude's event
  assert.match(gptDelta.brief, /SOLVED \(LOCKED/);
  assert.match(gptDelta.brief, /Double-jump bug/);

  state = BridgeShared.ackCursorInState(state, "chatgpt").state;
  assert.equal(BridgeShared.getDeltaFromState(state, "chatgpt").unreadCount, 0);
});
