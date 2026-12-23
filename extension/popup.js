/* Popup controller for ai-tab-bridge. */
(function () {
  "use strict";

  const S = globalThis.BridgeShared;

  function sendMsg(msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res?.ok) return reject(new Error(res?.error || "Bridge error"));
        resolve(res);
      });
    });
  }

  function toast(text, isErr = false) {
    const el = document.getElementById("toast");
    el.textContent = text;
    el.classList.toggle("err", isErr);
  }

  function renderBucket(listId, countId, items, bucket) {
    const ul = document.getElementById(listId);
    document.getElementById(countId).textContent = String(items.length);
    ul.innerHTML = "";
    if (!items.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "None yet.";
      ul.appendChild(li);
      return;
    }
    for (const item of items) {
      const li = document.createElement("li");
      li.className = "item";
      const text = document.createElement("div");
      text.textContent = item.text;
      li.appendChild(text);

      const foot = document.createElement("div");
      foot.className = "item-foot";
      const meta = document.createElement("span");
      meta.textContent =
        bucket === "inProgress"
          ? `owner: ${item.owner || "?"} · #${item.seq || 0}`
          : `${item.by || "user"} · #${item.seq || 0}`;
      foot.appendChild(meta);

      const acts = document.createElement("span");
      if (bucket === "todo" || bucket === "inProgress") {
        const b = document.createElement("button");
        b.textContent = "Solve";
        b.onclick = () => moveItem(item.id, "solved");
        acts.appendChild(b);
      } else if (bucket === "solved") {
        const b = document.createElement("button");
        b.textContent = "Reopen";
        b.onclick = () => moveItem(item.id, "todo");
        acts.appendChild(b);
      }
      const del = document.createElement("button");
      del.textContent = "×";
      del.onclick = () => moveItem(item.id, "delete");
      acts.appendChild(del);
      foot.appendChild(acts);
      li.appendChild(foot);
      ul.appendChild(li);
    }
  }

  async function moveItem(itemId, targetBucket) {
    try {
      await sendMsg({ type: "MOVE_ITEM", itemId, targetBucket, owner: "user" });
      await loadAll();
      toast("Updated shared state.");
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function refreshBrief() {
    try {
      const agent = document.getElementById("briefAgent").value;
      const { delta } = await sendMsg({ type: "GET_DELTA", forAgent: agent });
      document.getElementById("briefPreview").textContent = delta.brief;
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function loadAll() {
    try {
      const { state, settings, source } = await sendMsg({ type: "GET_STATE" });
      document.getElementById("modeBadge").textContent =
        source === "server"
          ? `Local Server Sync (${settings.serverUrl})`
          : "Standalone (Free Local Storage)";

      document.getElementById("autoCaptureToggle").checked = Boolean(settings.autoCapture);
      document.getElementById("useServerToggle").checked = Boolean(settings.useLocalServer);
      document.getElementById("serverUrlInput").value = settings.serverUrl || "http://127.0.0.1:8765";

      const sel = document.getElementById("projectSelect");
      sel.innerHTML = "";
      for (const proj of Object.values(state.projects)) {
        const opt = document.createElement("option");
        opt.value = proj.id;
        opt.textContent = proj.name;
        opt.selected = proj.id === state.activeProjectId;
        sel.appendChild(opt);
      }

      const active = state.projects[state.activeProjectId];
      renderBucket("solvedList", "solvedCount", active.solved || [], "solved");
      renderBucket("wipList", "wipCount", active.inProgress || [], "inProgress");
      renderBucket("todoList", "todoCount", active.todo || [], "todo");
      renderBucket("decList", "decCount", active.decisions || [], "decisions");
      await refreshBrief();
    } catch (err) {
      toast(err.message, true);
    }
  }

  // Tab switching
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const name = btn.dataset.tab;
      document.querySelectorAll(".panel").forEach((p) => {
        p.hidden = p.id !== `tab-${name}`;
      });
    });
  });

  document.getElementById("copyProtocolBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText(S.PROTOCOL_PROMPT);
    toast("Copied sync protocol prompt! Paste once in ChatGPT & Claude.");
  });

  document.getElementById("projectSelect").addEventListener("change", async (e) => {
    try {
      await sendMsg({ type: "SET_ACTIVE_PROJECT", projectId: e.target.value });
      await loadAll();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById("newProjectBtn").addEventListener("click", async () => {
    const name = prompt("New project name:");
    if (!name || !name.trim()) return;
    try {
      await sendMsg({ type: "CREATE_PROJECT", name: name.trim() });
      await loadAll();
      toast(`Created project "${name.trim()}".`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById("addBtn").addEventListener("click", async () => {
    const text = document.getElementById("addText").value.trim();
    if (!text) return;
    const bucket = document.getElementById("addBucket").value;
    try {
      await sendMsg({
        type: "APPLY_UPDATE",
        payload: { source: "user", summary: `${bucket}: ${text}`, [bucket]: [text] },
      });
      document.getElementById("addText").value = "";
      await loadAll();
      toast("Saved to shared state.");
    } catch (err) {
      toast(err.message, true);
    }
  });
  document.getElementById("addText").addEventListener("keydown", (e) => {
    if (e.key === "Enter") document.getElementById("addBtn").click();
  });

  document.getElementById("briefAgent").addEventListener("change", refreshBrief);
  document.getElementById("copyBriefBtn").addEventListener("click", async () => {
    const text = document.getElementById("briefPreview").textContent;
    await navigator.clipboard.writeText(text);
    toast("Copied compact delta brief.");
  });

  document.getElementById("applyPasteBtn").addEventListener("click", async () => {
    const raw = document.getElementById("pasteInput").value;
    const parsed = S.parseSyncUpdate(raw);
    if (!parsed) {
      toast("No valid [SYNC_UPDATE] JSON found.", true);
      return;
    }
    try {
      const source = document.getElementById("pasteSource").value;
      const res = await sendMsg({
        type: "APPLY_UPDATE",
        payload: { ...parsed, source },
      });
      document.getElementById("pasteInput").value = "";
      await loadAll();
      toast(`Saved event #${res.event?.seq || "?"} from ${source}.`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById("autoCaptureToggle").addEventListener("change", async (e) => {
    await sendMsg({ type: "SAVE_SETTINGS", patch: { autoCapture: e.target.checked } });
    toast(e.target.checked ? "Auto-capture enabled." : "Auto-capture disabled.");
  });

  document.getElementById("useServerToggle").addEventListener("change", async (e) => {
    const serverUrl = document.getElementById("serverUrlInput").value.trim();
    await sendMsg({ type: "SAVE_SETTINGS", patch: { useLocalServer: e.target.checked, serverUrl } });
    await loadAll();
  });

  document.getElementById("testServerBtn").addEventListener("click", async () => {
    const serverUrl = document.getElementById("serverUrlInput").value.trim();
    try {
      await sendMsg({ type: "SAVE_SETTINGS", patch: { serverUrl } });
      const res = await sendMsg({ type: "CHECK_SERVER", serverUrl });
      toast(`Connected! Writing ${res.markdownPath}`);
    } catch (err) {
      toast(`Cannot reach server: ${err.message}`, true);
    }
  });

  document.getElementById("pushLocalBtn").addEventListener("click", async () => {
    try {
      const serverUrl = document.getElementById("serverUrlInput").value.trim();
      await sendMsg({ type: "SAVE_SETTINGS", patch: { serverUrl } });
      await sendMsg({ type: "PUSH_LOCAL_TO_SERVER" });
      toast("Pushed local storage state to server!");
    } catch (err) {
      toast(err.message, true);
    }
  });

  loadAll();
})();
