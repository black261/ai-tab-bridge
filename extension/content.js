/* Content script for ai-tab-bridge.
 * Injects a tiny floating sync pill into ChatGPT, Claude, and Gemini tabs.
 * Falls back cleanly to clipboard copy whenever site DOM selectors change.
 */
(function () {
  "use strict";

  if (window.__aiTabBridgeLoaded) return;
  window.__aiTabBridgeLoaded = true;

  const S = globalThis.BridgeShared;

  function detectAgent() {
    const host = location.hostname;
    if (host.includes("chatgpt.com") || host.includes("chat.openai.com")) return "chatgpt";
    if (host.includes("claude.ai")) return "claude";
    if (host.includes("gemini.google.com")) return "gemini";
    return "unknown";
  }

  const AGENT = detectAgent();
  if (AGENT === "unknown") return;

  const SELECTORS = {
    chatgpt: {
      messages: ['[data-message-author-role="assistant"]', "article"],
      inputs: ["#prompt-textarea", 'textarea[placeholder]', 'div[contenteditable="true"]'],
    },
    claude: {
      messages: [".font-claude-response", ".font-claude-message", '[data-is-streaming="false"]'],
      inputs: ['div.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"]', "textarea"],
    },
    gemini: {
      messages: ["model-response", ".model-response-text"],
      inputs: ['.ql-editor[contenteditable="true"]', 'div[contenteditable="true"]', "textarea"],
    },
  };

  function sendMsg(msg) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        if (!res?.ok) return reject(new Error(res?.error || "Bridge error"));
        resolve(res);
      });
    });
  }

  function findInputElement() {
    const cfg = SELECTORS[AGENT];
    for (const sel of cfg.inputs) {
      const candidates = Array.from(document.querySelectorAll(sel));
      const visible = candidates.find((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 40 && rect.height > 18;
      });
      if (visible) return visible;
    }
    return null;
  }

  function insertTextIntoInput(el, text) {
    if (!el) return false;
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const next = el.value ? `${el.value.trimEnd()}\n\n${text}` : text;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    if (el.isContentEditable) {
      // execCommand keeps ProseMirror/React editor state in sync better than raw textContent.
      const prefix = el.innerText && el.innerText.trim() ? "\n\n" : "";
      const ok = document.execCommand && document.execCommand("insertText", false, prefix + text);
      if (!ok) {
        el.textContent = (el.textContent ? `${el.textContent}\n\n` : "") + text;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      }
      return true;
    }
    return false;
  }

  function extractLatestSyncUpdate() {
    const cfg = SELECTORS[AGENT];
    for (const sel of cfg.messages) {
      const nodes = Array.from(document.querySelectorAll(sel));
      for (let i = nodes.length - 1; i >= 0; i--) {
        const text = nodes[i].innerText || nodes[i].textContent || "";
        const parsed = S.parseSyncUpdate(text);
        if (parsed) return parsed;
      }
    }
    // Fallback: scan body text for the last [SYNC_UPDATE] block.
    return S.parseSyncUpdate(document.body?.innerText || "");
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    }
  }

  // ---- Floating Pill & Drawer UI ----
  const root = document.createElement("div");
  root.id = "ai-tab-bridge-root";

  const pill = document.createElement("button");
  pill.id = "atb-pill";
  pill.type = "button";
  const pillDot = document.createElement("span");
  pillDot.className = "atb-dot";
  const pillLabel = document.createElement("span");
  pillLabel.textContent = "Bridge";
  const pillBadge = document.createElement("span");
  pillBadge.className = "atb-badge";
  pillBadge.textContent = "0";
  pill.append(pillDot, pillLabel, pillBadge);

  const drawer = document.createElement("div");
  drawer.id = "atb-drawer";
  drawer.hidden = true;

  const header = document.createElement("div");
  header.className = "atb-header";
  const titleWrap = document.createElement("div");
  const titleEl = document.createElement("div");
  titleEl.className = "atb-title";
  titleEl.textContent = "AI Tab Bridge";
  const subEl = document.createElement("div");
  subEl.className = "atb-sub";
  subEl.textContent = `Tab: ${AGENT}`;
  titleWrap.append(titleEl, subEl);
  const closeBtn = document.createElement("button");
  closeBtn.className = "atb-icon-btn";
  closeBtn.type = "button";
  closeBtn.textContent = "×";
  header.append(titleWrap, closeBtn);

  const statusLine = document.createElement("div");
  statusLine.className = "atb-status";
  statusLine.textContent = "Ready.";

  const btnRow = document.createElement("div");
  btnRow.className = "atb-actions";

  const injectBtn = document.createElement("button");
  injectBtn.className = "atb-btn atb-primary";
  injectBtn.type = "button";
  injectBtn.textContent = "Inject Sync Brief";

  const captureBtn = document.createElement("button");
  captureBtn.className = "atb-btn";
  captureBtn.type = "button";
  captureBtn.textContent = "Capture Reply Update";

  const protocolBtn = document.createElement("button");
  protocolBtn.className = "atb-btn";
  protocolBtn.type = "button";
  protocolBtn.textContent = "Copy Protocol Prompt";

  const ackBtn = document.createElement("button");
  ackBtn.className = "atb-btn atb-secondary";
  ackBtn.type = "button";
  ackBtn.textContent = "Mark Updates Seen";

  btnRow.append(injectBtn, captureBtn, protocolBtn, ackBtn);

  const preview = document.createElement("pre");
  preview.className = "atb-preview";
  preview.hidden = true;

  const confirmRow = document.createElement("div");
  confirmRow.className = "atb-confirm-row";
  confirmRow.hidden = true;
  const saveCaptureBtn = document.createElement("button");
  saveCaptureBtn.className = "atb-btn atb-primary";
  saveCaptureBtn.type = "button";
  saveCaptureBtn.textContent = "Save to Shared Memory";
  const cancelCaptureBtn = document.createElement("button");
  cancelCaptureBtn.className = "atb-btn";
  cancelCaptureBtn.type = "button";
  cancelCaptureBtn.textContent = "Cancel";
  confirmRow.append(saveCaptureBtn, cancelCaptureBtn);

  const hint = document.createElement("div");
  hint.className = "atb-hint";
  hint.textContent = "Tip: Click the extension icon to manage tasks, locks, and local server sync.";

  drawer.append(header, statusLine, btnRow, preview, confirmRow, hint);
  root.append(drawer, pill);
  document.body.appendChild(root);

  let pendingUpdate = null;
  let lastAutoSeenHash = "";
  let currentSettings = { autoCapture: false };

  function setStatus(text, isError = false) {
    statusLine.textContent = text;
    statusLine.classList.toggle("atb-error", isError);
  }

  function clearPending() {
    pendingUpdate = null;
    preview.hidden = true;
    confirmRow.hidden = true;
  }

  async function refreshBadge() {
    try {
      const [{ delta }, { settings }] = await Promise.all([
        sendMsg({ type: "GET_DELTA", forAgent: AGENT }),
        sendMsg({ type: "GET_SETTINGS" }),
      ]);
      currentSettings = settings || currentSettings;
      const count = delta.unreadCount || 0;
      pillBadge.textContent = count > 0 ? `${count} new` : "0";
      pillBadge.classList.toggle("has-unread", count > 0);
      subEl.textContent = `${delta.projectName} · tab: ${AGENT} · #${delta.latestSeq}`;
    } catch (err) {
      subEl.textContent = `Bridge offline (${err.message})`;
    }
  }

  pill.addEventListener("click", async () => {
    drawer.hidden = !drawer.hidden;
    if (!drawer.hidden) {
      await refreshBadge();
      setStatus("Ready.");
    }
  });
  closeBtn.addEventListener("click", () => {
    drawer.hidden = true;
  });

  injectBtn.addEventListener("click", async () => {
    try {
      const { delta } = await sendMsg({ type: "GET_DELTA", forAgent: AGENT });
      const input = findInputElement();
      const inserted = insertTextIntoInput(input, delta.brief);
      await copyToClipboard(delta.brief);
      await sendMsg({ type: "ACK_CURSOR", agent: AGENT, seq: delta.latestSeq });
      if (inserted) {
        setStatus(`Injected delta (${delta.unreadCount} new) into chat & copied backup.`);
      } else {
        setStatus(`Copied delta (${delta.unreadCount} new) — press Ctrl+V to paste.`);
      }
      await refreshBadge();
    } catch (err) {
      setStatus(err.message, true);
    }
  });

  protocolBtn.addEventListener("click", async () => {
    const input = findInputElement();
    const inserted = insertTextIntoInput(input, S.PROTOCOL_PROMPT);
    await copyToClipboard(S.PROTOCOL_PROMPT);
    setStatus(
      inserted
        ? "Inserted protocol prompt into chat (also copied)."
        : "Copied protocol prompt — paste it once in this chat."
    );
  });

  captureBtn.addEventListener("click", () => {
    const parsed = extractLatestSyncUpdate();
    if (!parsed) {
      clearPending();
      setStatus("No [SYNC_UPDATE] JSON block found yet. Click Copy Protocol first.", true);
      return;
    }
    pendingUpdate = { ...parsed, source: AGENT };
    preview.textContent = JSON.stringify(
      {
        source: AGENT,
        summary: parsed.summary,
        solved: parsed.solved,
        in_progress: parsed.inProgress,
        todo: parsed.todo,
        files: parsed.files,
        decisions: parsed.decisions,
      },
      null,
      2
    );
    preview.hidden = false;
    confirmRow.hidden = false;
    setStatus("Preview captured update below, then click Save.");
  });

  saveCaptureBtn.addEventListener("click", async () => {
    if (!pendingUpdate) return;
    try {
      const hash = S.hashString(`${AGENT}:${pendingUpdate.raw}`);
      const res = await sendMsg({
        type: "APPLY_UPDATE",
        payload: pendingUpdate,
        captureHash: hash,
        force: true,
      });
      clearPending();
      setStatus(`Saved #${res.event?.seq || "?"} to shared memory (${res.source}).`);
      await refreshBadge();
    } catch (err) {
      setStatus(err.message, true);
    }
  });

  cancelCaptureBtn.addEventListener("click", () => {
    clearPending();
    setStatus("Capture canceled.");
  });

  ackBtn.addEventListener("click", async () => {
    try {
      await sendMsg({ type: "ACK_CURSOR", agent: AGENT });
      setStatus(`Marked all updates seen for ${AGENT}.`);
      await refreshBadge();
    } catch (err) {
      setStatus(err.message, true);
    }
  });

  // Gentle opt-in auto-capture watcher (never auto-sends prompts).
  setInterval(async () => {
    if (!currentSettings.autoCapture) return;
    try {
      const parsed = extractLatestSyncUpdate();
      if (!parsed) return;
      const hash = S.hashString(`${AGENT}:${parsed.raw}`);
      if (hash === lastAutoSeenHash) return;
      lastAutoSeenHash = hash;
      const res = await sendMsg({
        type: "APPLY_UPDATE",
        payload: { ...parsed, source: AGENT },
        captureHash: hash,
      });
      if (!res.skipped) {
        setStatus(`Auto-saved #${res.event?.seq || "?"} from ${AGENT}.`);
        await refreshBadge();
      }
    } catch {
      // Ignore transient errors while streaming.
    }
  }, 4000);

  refreshBadge();
  setInterval(refreshBadge, 6000);
})();
