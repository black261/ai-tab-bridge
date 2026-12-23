/* Universal shared state logic for ai-tab-bridge (extension + Node tests). */
(function (root) {
  "use strict";

  const MAX_EVENTS = 100;
  const DEFAULT_AGENTS = ["chatgpt", "claude", "gemini"];

  const PROTOCOL_PROMPT = [
    "We are collaborating on a single project with another AI assistant using a shared state bridge.",
    "",
    "Rules:",
    "1. Before suggesting changes, read any [BRIDGE_STATE] block I send you.",
    '2. NEVER re-solve or undo items listed under "SOLVED (LOCKED)" unless I explicitly reopen them.',
    '3. NEVER edit files/tasks listed under "IN_PROGRESS" owned by the other AI.',
    "4. At the end of every response where you make a change, fix a bug, make a decision, or finish a task, append this compact JSON block:",
    "",
    "[SYNC_UPDATE]",
    "{",
    '  "summary": "Short 1-line description of what changed",',
    '  "solved": ["Task or bug now fixed (include file name)"],',
    '  "in_progress": ["Task currently being worked on"],',
    '  "todo": ["New follow-up task discovered"],',
    '  "files": ["path/to/changed_file"],',
    '  "decisions": ["Key rule or architecture choice to remember"]',
    "}",
    "[/SYNC_UPDATE]",
    "",
    "Keep every list empty [] if nothing applies. Keep strings short to save tokens.",
  ].join("\n");

  function utcNow() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  }

  function normalizeKey(text) {
    return String(text || "").trim().toLowerCase().replace(/\s+/g, " ");
  }

  function slugifyId(name) {
    const slug = String(name || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48);
    return slug || `proj-${Math.random().toString(16).slice(2, 8)}`;
  }

  function newItemId(prefix) {
    return `${prefix}_${Math.random().toString(16).slice(2, 10)}`;
  }

  function cleanList(values, maxLen = 240) {
    if (!values) return [];
    const arr = Array.isArray(values) ? values : typeof values === "string" ? [values] : [];
    const out = [];
    const seen = new Set();
    for (const raw of arr) {
      if (typeof raw !== "string") continue;
      const text = raw.trim().replace(/\s+/g, " ").slice(0, maxLen);
      const key = normalizeKey(text);
      if (text && !seen.has(key)) {
        seen.add(key);
        out.push(text);
      }
    }
    return out;
  }

  function makeEmptyProject(id, name) {
    return {
      id,
      name: String(name || "My Project").trim() || "My Project",
      seq: 0,
      updatedAt: utcNow(),
      solved: [],
      inProgress: [],
      todo: [],
      decisions: [],
      events: [],
      cursors: { chatgpt: 0, claude: 0, gemini: 0 },
    };
  }

  function makeEmptyState() {
    return {
      version: 1,
      activeProjectId: "default",
      projects: {
        default: makeEmptyProject("default", "My Game Project"),
      },
    };
  }

  function ensureState(state) {
    if (!state || typeof state !== "object" || !state.projects || !Object.keys(state.projects).length) {
      return makeEmptyState();
    }
    const next = JSON.parse(JSON.stringify(state));
    if (!next.activeProjectId || !next.projects[next.activeProjectId]) {
      next.activeProjectId = Object.keys(next.projects)[0];
    }
    for (const proj of Object.values(next.projects)) {
      proj.solved = Array.isArray(proj.solved) ? proj.solved : [];
      proj.inProgress = Array.isArray(proj.inProgress) ? proj.inProgress : [];
      proj.todo = Array.isArray(proj.todo) ? proj.todo : [];
      proj.decisions = Array.isArray(proj.decisions) ? proj.decisions : [];
      proj.events = Array.isArray(proj.events) ? proj.events : [];
      proj.cursors = proj.cursors && typeof proj.cursors === "object" ? proj.cursors : {};
      for (const agent of DEFAULT_AGENTS) {
        if (typeof proj.cursors[agent] !== "number") proj.cursors[agent] = 0;
      }
    }
    return next;
  }

  function applyUpdateToState(rawState, update) {
    const state = ensureState(rawState);
    const pid = update.projectId && state.projects[update.projectId]
      ? update.projectId
      : state.activeProjectId;
    const project = state.projects[pid];
    const src = String(update.source || "user").trim().toLowerCase() || "user";

    const solvedList = cleanList(update.solved);
    const inProgList = cleanList(update.inProgress || update.in_progress);
    const todoList = cleanList(update.todo);
    const decList = cleanList(update.decisions);
    const fileList = cleanList(update.files, 160);
    let summaryText = String(update.summary || "").trim().replace(/\s+/g, " ").slice(0, 300);

    if (!summaryText && !solvedList.length && !inProgList.length && !todoList.length && !decList.length && !fileList.length) {
      throw new Error("Update is empty.");
    }

    const now = utcNow();
    const seq = Number(project.seq || 0) + 1;
    project.seq = seq;
    project.updatedAt = now;

    // 1. Solved locks out duplicates and clears matching todo / inProgress items.
    const solvedKeys = new Set(project.solved.map((x) => normalizeKey(x.text)));
    for (const text of solvedList) {
      const key = normalizeKey(text);
      if (!solvedKeys.has(key)) {
        project.solved.unshift({ id: newItemId("sol"), text, by: src, seq, at: now });
        solvedKeys.add(key);
      }
      project.inProgress = project.inProgress.filter((x) => normalizeKey(x.text) !== key);
      project.todo = project.todo.filter((x) => normalizeKey(x.text) !== key);
    }

    // 2. In-progress items cannot silently reopen solved items.
    for (const text of inProgList) {
      const key = normalizeKey(text);
      if (solvedKeys.has(key)) continue;
      const existing = project.inProgress.find((x) => normalizeKey(x.text) === key);
      if (existing) {
        existing.owner = src;
        existing.seq = seq;
        existing.at = now;
      } else {
        project.inProgress.unshift({ id: newItemId("wip"), text, owner: src, seq, at: now });
      }
      project.todo = project.todo.filter((x) => normalizeKey(x.text) !== key);
    }

    // 3. Todo items skip anything already tracked.
    const wipKeys = new Set(project.inProgress.map((x) => normalizeKey(x.text)));
    const todoKeys = new Set(project.todo.map((x) => normalizeKey(x.text)));
    for (const text of todoList) {
      const key = normalizeKey(text);
      if (solvedKeys.has(key) || wipKeys.has(key) || todoKeys.has(key)) continue;
      project.todo.push({ id: newItemId("tod"), text, by: src, seq, at: now });
      todoKeys.add(key);
    }

    // 4. Decisions are deduplicated.
    const decKeys = new Set(project.decisions.map((x) => normalizeKey(x.text)));
    for (const text of decList) {
      const key = normalizeKey(text);
      if (decKeys.has(key)) continue;
      project.decisions.push({ id: newItemId("dec"), text, by: src, seq, at: now });
      decKeys.add(key);
    }

    if (!summaryText) {
      const parts = [];
      if (solvedList.length) parts.push(`solved ${solvedList.length}`);
      if (inProgList.length) parts.push(`started ${inProgList.length}`);
      if (todoList.length) parts.push(`added ${todoList.length} todo`);
      if (decList.length) parts.push(`added ${decList.length} decision`);
      summaryText = parts.join(", ") || "Updated state";
    }

    const event = {
      seq,
      from: src,
      summary: summaryText,
      files: fileList,
      solved: solvedList,
      inProgress: inProgList,
      todo: todoList,
      decisions: decList,
      at: now,
    };
    project.events.unshift(event);
    project.events = project.events.slice(0, MAX_EVENTS);

    if (DEFAULT_AGENTS.includes(src)) {
      project.cursors[src] = seq;
    }

    return { state, project, event };
  }

  function moveItemInState(rawState, itemId, targetBucket, owner = "user", projectId = null) {
    if (!["solved", "inProgress", "todo", "delete"].includes(targetBucket)) {
      throw new Error(`Invalid bucket: ${targetBucket}`);
    }
    const state = ensureState(rawState);
    const pid = projectId && state.projects[projectId] ? projectId : state.activeProjectId;
    const project = state.projects[pid];

    let foundBucket = null;
    let foundItem = null;
    for (const bucket of ["solved", "inProgress", "todo", "decisions"]) {
      const hit = project[bucket].find((x) => x.id === itemId);
      if (hit) {
        foundBucket = bucket;
        foundItem = hit;
        break;
      }
    }
    if (!foundItem || !foundBucket) throw new Error("Item not found.");

    project[foundBucket] = project[foundBucket].filter((x) => x.id !== itemId);
    const seq = Number(project.seq || 0) + 1;
    const now = utcNow();
    project.seq = seq;
    project.updatedAt = now;
    const actor = String(owner || "user").trim().toLowerCase() || "user";

    if (targetBucket !== "delete") {
      const moved = { id: foundItem.id, text: foundItem.text, seq, at: now };
      if (targetBucket === "inProgress") moved.owner = actor;
      else moved.by = actor;
      project[targetBucket].unshift(moved);
    }

    project.events.unshift({
      seq,
      from: actor,
      summary: targetBucket === "delete" ? `removed: ${foundItem.text}` : `moved ${foundBucket}→${targetBucket}: ${foundItem.text}`,
      files: [],
      solved: targetBucket === "solved" ? [foundItem.text] : [],
      inProgress: targetBucket === "inProgress" ? [foundItem.text] : [],
      todo: targetBucket === "todo" ? [foundItem.text] : [],
      decisions: [],
      at: now,
    });
    project.events = project.events.slice(0, MAX_EVENTS);
    return { state, project };
  }

  function ackCursorInState(rawState, agent, seq = null, projectId = null) {
    const state = ensureState(rawState);
    const pid = projectId && state.projects[projectId] ? projectId : state.activeProjectId;
    const project = state.projects[pid];
    const target = String(agent || "").trim().toLowerCase();
    if (!target) throw new Error("Agent is required.");
    const desired = seq === null || seq === undefined ? Number(project.seq || 0) : Number(seq);
    project.cursors[target] = Math.max(Number(project.cursors[target] || 0), Math.min(desired, Number(project.seq || 0)));
    return { state, project };
  }

  function getDeltaFromState(rawState, forAgent, full = false, projectId = null) {
    const state = ensureState(rawState);
    const pid = projectId && state.projects[projectId] ? projectId : state.activeProjectId;
    const project = state.projects[pid];
    const target = String(forAgent || "claude").trim().toLowerCase();
    const cursor = full ? 0 : Number(project.cursors[target] || 0);
    const unreadEvents = project.events
      .filter((ev) => Number(ev.seq) > cursor && ev.from !== target)
      .sort((a, b) => Number(a.seq) - Number(b.seq));

    return {
      projectId: project.id,
      projectName: project.name,
      for: target,
      cursor,
      latestSeq: Number(project.seq || 0),
      unreadCount: unreadEvents.length,
      unreadEvents,
      brief: renderBrief(project, target, unreadEvents),
    };
  }

  function renderBrief(project, forAgent = "claude", unreadEvents = null) {
    const target = String(forAgent || "ai").trim().toLowerCase();
    const unread = unreadEvents !== null
      ? unreadEvents
      : project.events
          .filter((ev) => Number(ev.seq) > Number((project.cursors && project.cursors[target]) || 0) && ev.from !== target)
          .sort((a, b) => Number(a.seq) - Number(b.seq));

    const lines = [`[BRIDGE_STATE project="${project.name}" for="${target}" seq=${project.seq || 0}]`];
    if (unread.length) {
      lines.push("NEW SINCE YOUR LAST TURN:");
      for (const ev of unread.slice(-8)) {
        const filesSuffix = ev.files && ev.files.length ? ` (files: ${ev.files.join(", ")})` : "";
        lines.push(`- #${ev.seq} [${ev.from}] ${ev.summary}${filesSuffix}`);
      }
    } else {
      lines.push("NEW SINCE YOUR LAST TURN: (none)");
    }

    const solved = (project.solved || []).slice(0, 12);
    if (solved.length) {
      lines.push("SOLVED (LOCKED — DO NOT redo):");
      for (const item of solved) lines.push(`- [x] ${item.text}`);
      const extra = (project.solved || []).length - solved.length;
      if (extra > 0) lines.push(`- (+${extra} earlier solved items)`);
    }

    const wip = project.inProgress || [];
    if (wip.length) {
      lines.push("IN_PROGRESS (respect owner locks):");
      for (const item of wip) lines.push(`- [~] ${item.text} (owner: ${item.owner || "unknown"})`);
    }

    const todo = (project.todo || []).slice(0, 10);
    if (todo.length) {
      lines.push("TODO:");
      for (const item of todo) lines.push(`- [ ] ${item.text}`);
    }

    const decisions = (project.decisions || []).slice(0, 8);
    if (decisions.length) {
      lines.push("DECISIONS:");
      for (const item of decisions) lines.push(`- ${item.text}`);
    }

    lines.push("Reminder: Do NOT redo SOLVED items. End with a [SYNC_UPDATE] JSON block when making changes.");
    lines.push("[/BRIDGE_STATE]");
    return lines.join("\n");
  }

  /** Extract the latest [SYNC_UPDATE]...[/SYNC_UPDATE] JSON object from assistant text. */
  function parseSyncUpdate(text) {
    if (!text || typeof text !== "string") return null;
    const regex = /\[SYNC_UPDATE\]([\s\S]*?)\[\/SYNC_UPDATE\]/gi;
    let match = null;
    let last = null;
    while ((match = regex.exec(text)) !== null) {
      last = match[1];
    }
    if (!last) return null;

    let cleaned = last.trim();
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    // Narrow to outer JSON object in case extra prose slipped inside tags.
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) return null;
    const jsonSlice = cleaned.slice(start, end + 1);
    let parsed;
    try {
      parsed = JSON.parse(jsonSlice);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
      solved: cleanList(parsed.solved),
      inProgress: cleanList(parsed.in_progress || parsed.inProgress),
      todo: cleanList(parsed.todo),
      files: cleanList(parsed.files, 160),
      decisions: cleanList(parsed.decisions),
      raw: jsonSlice,
    };
  }

  /** Fast non-cryptographic hash used to avoid duplicate auto-captures. */
  function hashString(str) {
    let h = 5381;
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      h = ((h << 5) + h) ^ s.charCodeAt(i);
    }
    return (h >>> 0).toString(16);
  }

  const api = {
    DEFAULT_AGENTS,
    PROTOCOL_PROMPT,
    utcNow,
    normalizeKey,
    slugifyId,
    makeEmptyProject,
    makeEmptyState,
    ensureState,
    applyUpdateToState,
    moveItemInState,
    ackCursorInState,
    getDeltaFromState,
    renderBrief,
    parseSyncUpdate,
    hashString,
  };

  root.BridgeShared = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
