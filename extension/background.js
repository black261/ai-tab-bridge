/* Background service worker for ai-tab-bridge.
 * Supports 100% standalone chrome.storage.local OR optional sync with local server.py.
 */
importScripts("shared.js");

const S = globalThis.BridgeShared;
const STATE_KEY = "bridgeState";
const SETTINGS_KEY = "bridgeSettings";
const HASHES_KEY = "bridgeCapturedHashes";

const DEFAULT_SETTINGS = {
  useLocalServer: false,
  serverUrl: "http://127.0.0.1:8765",
  autoCapture: false,
};

async function getSettings() {
  const data = await chrome.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(data[SETTINGS_KEY] || {}) };
}

async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  next.serverUrl = String(next.serverUrl || DEFAULT_SETTINGS.serverUrl).replace(/\/+$/, "");
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

async function loadLocalState() {
  const data = await chrome.storage.local.get(STATE_KEY);
  return S.ensureState(data[STATE_KEY]);
}

async function saveLocalState(state) {
  const ensured = S.ensureState(state);
  await chrome.storage.local.set({ [STATE_KEY]: ensured });
  return ensured;
}

async function serverFetch(settings, path, opts = {}) {
  const url = `${settings.serverUrl}${path}`;
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `Local server HTTP ${res.status}`);
  return body;
}

async function getState() {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const remote = await serverFetch(settings, "/api/state");
    await saveLocalState(remote);
    return { state: remote, settings, source: "server" };
  }
  return { state: await loadLocalState(), settings, source: "local" };
}

async function getDelta(forAgent, full = false) {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const qs = `?for=${encodeURIComponent(forAgent)}&full=${full ? "1" : "0"}`;
    const delta = await serverFetch(settings, `/api/delta${qs}`);
    return { delta, source: "server" };
  }
  const state = await loadLocalState();
  return { delta: S.getDeltaFromState(state, forAgent, full), source: "local" };
}

async function applyUpdate(payload) {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const res = await serverFetch(settings, "/api/update", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.state) await saveLocalState(res.state);
    return { ...res, source: "server" };
  }
  const state = await loadLocalState();
  const res = S.applyUpdateToState(state, payload);
  await saveLocalState(res.state);
  return { ...res, source: "local" };
}

async function ackCursor(agent, seq = null) {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const res = await serverFetch(settings, "/api/ack", {
      method: "POST",
      body: JSON.stringify({ agent, seq }),
    });
    if (res.state) await saveLocalState(res.state);
    return res;
  }
  const state = await loadLocalState();
  const res = S.ackCursorInState(state, agent, seq);
  await saveLocalState(res.state);
  return res;
}

async function moveItem(itemId, targetBucket, owner = "user") {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const res = await serverFetch(settings, "/api/item/move", {
      method: "POST",
      body: JSON.stringify({ itemId, targetBucket, owner }),
    });
    if (res.state) await saveLocalState(res.state);
    return res;
  }
  const state = await loadLocalState();
  const res = S.moveItemInState(state, itemId, targetBucket, owner);
  await saveLocalState(res.state);
  return res;
}

async function createProject(name) {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const state = await serverFetch(settings, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name, activate: true }),
    });
    await saveLocalState(state);
    return state;
  }
  const state = await loadLocalState();
  let pid = S.slugifyId(name);
  const base = pid;
  let i = 2;
  while (state.projects[pid]) {
    pid = `${base}-${i++}`;
  }
  state.projects[pid] = S.makeEmptyProject(pid, name);
  state.activeProjectId = pid;
  return await saveLocalState(state);
}

async function setActiveProject(projectId) {
  const settings = await getSettings();
  if (settings.useLocalServer) {
    const state = await serverFetch(settings, "/api/projects/active", {
      method: "POST",
      body: JSON.stringify({ projectId }),
    });
    await saveLocalState(state);
    return state;
  }
  const state = await loadLocalState();
  if (!state.projects[projectId]) throw new Error("Project not found.");
  state.activeProjectId = projectId;
  return await saveLocalState(state);
}

async function recordCapturedHash(hash) {
  const data = await chrome.storage.local.get(HASHES_KEY);
  const list = Array.isArray(data[HASHES_KEY]) ? data[HASHES_KEY] : [];
  if (list.includes(hash)) return false;
  list.unshift(hash);
  await chrome.storage.local.set({ [HASHES_KEY]: list.slice(0, 150) });
  return true;
}

async function hasCapturedHash(hash) {
  const data = await chrome.storage.local.get(HASHES_KEY);
  const list = Array.isArray(data[HASHES_KEY]) ? data[HASHES_KEY] : [];
  return list.includes(hash);
}

async function pushLocalStateToServer() {
  const settings = await getSettings();
  const state = await loadLocalState();
  const saved = await serverFetch(settings, "/api/state", {
    method: "PUT",
    body: JSON.stringify(state),
  });
  await saveLocalState(saved);
  return saved;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    switch (message?.type) {
      case "GET_STATE":
        return await getState();
      case "GET_SETTINGS":
        return { settings: await getSettings() };
      case "SAVE_SETTINGS":
        return { settings: await saveSettings(message.patch || {}) };
      case "GET_DELTA":
        return await getDelta(message.forAgent, Boolean(message.full));
      case "APPLY_UPDATE": {
        if (message.captureHash) {
          const already = await hasCapturedHash(message.captureHash);
          if (already && !message.force) {
            return { skipped: true, reason: "already_captured" };
          }
        }
        const res = await applyUpdate(message.payload || {});
        if (message.captureHash) {
          await recordCapturedHash(message.captureHash);
        }
        return res;
      }
      case "HAS_HASH":
        return { seen: await hasCapturedHash(message.hash) };
      case "ACK_CURSOR":
        return await ackCursor(message.agent, message.seq);
      case "MOVE_ITEM":
        return await moveItem(message.itemId, message.targetBucket, message.owner);
      case "CREATE_PROJECT":
        return { state: await createProject(message.name) };
      case "SET_ACTIVE_PROJECT":
        return { state: await setActiveProject(message.projectId) };
      case "CHECK_SERVER": {
        const settings = await getSettings();
        return await serverFetch(
          { ...settings, serverUrl: (message.serverUrl || settings.serverUrl).replace(/\/+$/, "") },
          "/api/health"
        );
      }
      case "PUSH_LOCAL_TO_SERVER":
        return { state: await pushLocalStateToServer() };
      default:
        throw new Error(`Unknown message type: ${message?.type}`);
    }
  })()
    .then((data) => sendResponse({ ok: true, ...data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
  return true;
});
