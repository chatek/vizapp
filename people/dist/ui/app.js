// electron/main/people/scheduler/contract.ts
var SCHEDULER_CAPS = {
  maxRules: 32,
  maxFilesPerRun: 500,
  maxFileBytes: 1024 * 1024,
  minIntervalMs: 6e4
};
var SCHEDULER_ROUTES = {
  state: "/api/scheduler",
  rules: "/api/scheduler/rules",
  run: (id) => `/api/scheduler/rules/${encodeURIComponent(id)}/run`,
  dryRun: (id) => `/api/scheduler/rules/${encodeURIComponent(id)}/dry-run`,
  pause: "/api/scheduler/pause"
};

// electron/main/people/focus-contract.ts
var PEOPLE_FOCUS_ROUTE = "/api/focus";
var FOCUS_ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

// electron/main/people/delegation/contract.ts
var DELEGATION_TOOLS = {
  crawl: "vclaw_room_crawl",
  publish: "vclaw_room_publish",
  search: "vclaw_kb_search",
  dom: "vclaw_dom_to_kb"
};
var TOOLS_BY_MODE = {
  off: [],
  observer: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search],
  copilot: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search, DELEGATION_TOOLS.publish, DELEGATION_TOOLS.dom],
  autonomous: [DELEGATION_TOOLS.crawl, DELEGATION_TOOLS.search, DELEGATION_TOOLS.publish, DELEGATION_TOOLS.dom]
};
var DELEGATION_ROUTES = {
  state: "/api/delegation",
  policy: (roomId) => `/api/delegation/rooms/${encodeURIComponent(roomId)}/policy`,
  audit: "/api/delegation/audit"
};
var DELEGATION_LIMITS = { maxArgsBytes: 8 * 1024, maxResultBytes: 64 * 1024, auditLines: 200 };

// people/src/ui/app.ts
var WEB_DOOR = "https://arc.vclawhub.com";
var ROUTE = {
  rooms: "/api/rooms",
  roster: "/api/roster",
  meta: "/api/people/meta",
  inbox: "/api/inbox",
  join: (roomId) => `/api/room/${encodeURIComponent(roomId)}/join`,
  send: (roomId) => `/api/room/${encodeURIComponent(roomId)}/send`,
  focus: PEOPLE_FOCUS_ROUTE
};
function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
function asRecord(value) {
  return value !== null && typeof value === "object" ? value : null;
}
function unwrap(value, key, check) {
  const record = asRecord(value);
  if (record === null) return null;
  const inner = asRecord(record[key]);
  if (inner !== null && check(inner)) return inner;
  return check(record) ? record : null;
}
function asRoomSnapshot(value) {
  return unwrap(value, "snapshot", (r) => Array.isArray(r.rooms) && r.state !== void 0);
}
function asRosterSnapshot(value) {
  return unwrap(value, "roster", (r) => Array.isArray(r.peers) && r.state !== void 0);
}
function asMeta(value) {
  const record = asRecord(value);
  if (record === null || typeof record.rooms !== "string") return null;
  return record;
}
function asInboxSnapshot(value) {
  const record = asRecord(value);
  const inner = record === null ? null : asRecord(record.snapshot);
  if (inner === null) return null;
  if (inner.state !== "live" && inner.state !== "cached" && inner.state !== "unavailable") return null;
  if (!Array.isArray(inner.messages)) return null;
  return inner;
}
function asFocusState(value) {
  const record = asRecord(value);
  if (record === null || !("roomId" in record)) return null;
  if (record.roomId !== null && typeof record.roomId !== "string") return null;
  return {
    roomId: record.roomId,
    applied: record.applied === true,
    ...typeof record.degraded === "string" ? { degraded: record.degraded } : {}
  };
}
function httpStatus(error) {
  if (error === null || typeof error !== "object" || !("status" in error)) return null;
  const status = error.status;
  return typeof status === "number" ? status : null;
}
function asSchedulerSnapshot(value) {
  const record = asRecord(value);
  if (record === null) return null;
  const inner = asRecord(record.snapshot);
  const snapshot = inner ?? record;
  if (snapshot.state !== "live" && snapshot.state !== "degraded" && snapshot.state !== "off") return null;
  if (typeof snapshot.paused !== "boolean" || !Array.isArray(snapshot.rules)) return null;
  const index = asRecord(snapshot.index);
  if (index === null || typeof index.documents !== "number") return null;
  const rules = [];
  for (const raw of snapshot.rules) {
    const rule = asRecord(raw);
    if (rule === null) return null;
    if (typeof rule.id !== "string" || typeof rule.name !== "string") return null;
    if (typeof rule.targetRoom !== "string" || typeof rule.visibility !== "string") return null;
    if (typeof rule.enabled !== "boolean" || typeof rule.dryRunCompleted !== "boolean") return null;
    if (!Array.isArray(rule.globs)) return null;
    const trigger = asRecord(rule.trigger);
    if (trigger === null) return null;
    if (trigger.kind === "interval") {
      if (typeof trigger.ms !== "number") return null;
    } else if (trigger.kind === "cron") {
      if (typeof trigger.expr !== "string") return null;
    } else if (trigger.kind !== "watch") {
      return null;
    }
    rules.push(raw);
  }
  return { ...snapshot, rules };
}
var DELEGATION_MODES = ["off", "observer", "copilot", "autonomous"];
var DELEGATION_TOOL_NAMES = Object.values(DELEGATION_TOOLS);
var DELEGATION_OUTCOMES = [
  "ok",
  "refused",
  "approved",
  "denied",
  "capped"
];
function isDelegationMode(value) {
  return typeof value === "string" && DELEGATION_MODES.includes(value);
}
function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
function asDelegationSnapshot(value) {
  const record = asRecord(value);
  if (record === null) return null;
  if (record.state !== "live" && record.state !== "degraded" && record.state !== "off") return null;
  if (!Array.isArray(record.policies) || !Array.isArray(record.audit) || !Array.isArray(record.usage)) {
    return null;
  }
  const policies = [];
  for (const raw of record.policies) {
    const policy = asRecord(raw);
    if (policy === null || typeof policy.roomId !== "string") return null;
    if (!isDelegationMode(policy.mode)) return null;
    const caps = asRecord(policy.caps);
    if (caps === null) return null;
    if (!isNonNegativeInteger(caps.turnsPerHour) || !isNonNegativeInteger(caps.publishesPerHour)) {
      return null;
    }
    policies.push({
      roomId: policy.roomId,
      mode: policy.mode,
      caps: { turnsPerHour: caps.turnsPerHour, publishesPerHour: caps.publishesPerHour }
    });
  }
  const audit = [];
  for (const raw of record.audit) {
    const entry = asRecord(raw);
    if (entry === null || typeof entry.at !== "string" || typeof entry.roomId !== "string") return null;
    if (typeof entry.tool !== "string" || !DELEGATION_TOOL_NAMES.includes(entry.tool)) return null;
    if (typeof entry.outcome !== "string") return null;
    if (!DELEGATION_OUTCOMES.includes(entry.outcome)) return null;
    if ("detail" in entry && typeof entry.detail !== "string") return null;
    audit.push({
      at: entry.at,
      roomId: entry.roomId,
      tool: entry.tool,
      outcome: entry.outcome,
      ...typeof entry.detail === "string" ? { detail: entry.detail } : {}
    });
  }
  const usage = [];
  for (const raw of record.usage) {
    const entry = asRecord(raw);
    if (entry === null || typeof entry.roomId !== "string") return null;
    if (!isNonNegativeInteger(entry.turns) || !isNonNegativeInteger(entry.publishes)) return null;
    usage.push({ roomId: entry.roomId, turns: entry.turns, publishes: entry.publishes });
  }
  return {
    state: record.state,
    policies,
    audit,
    usage,
    ...typeof record.degraded === "string" ? { degraded: record.degraded } : {}
  };
}
function delegationToolsLabel(mode) {
  const tools = TOOLS_BY_MODE[mode];
  if (tools.length === 0) return "no tools";
  if (mode === "observer") return "crawl \xB7 search";
  return "crawl \xB7 search \xB7 + publish \xB7 dom";
}
var DELEGATION_TOOL_SHORT = {
  [DELEGATION_TOOLS.crawl]: "crawl",
  [DELEGATION_TOOLS.publish]: "publish",
  [DELEGATION_TOOLS.search]: "search",
  [DELEGATION_TOOLS.dom]: "dom"
};
function clockTime(iso) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "--:--";
  const at = new Date(ms);
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}
function formatInterval(ms) {
  if (ms % 36e5 === 0) return `${ms / 36e5}h`;
  if (ms % 6e4 === 0) return `${ms / 6e4}m`;
  if (ms % 1e3 === 0) return `${ms / 1e3}s`;
  return `${ms}ms`;
}
function triggerLabel(trigger) {
  if (trigger.kind === "interval") return `every ${formatInterval(trigger.ms)}`;
  if (trigger.kind === "cron") return `cron ${trigger.expr}`;
  return "watch";
}
function isInboxMessage(value) {
  const record = asRecord(value);
  return record !== null && typeof record.seq === "number" && typeof record.kind === "string";
}
function relative(ms) {
  if (ms === null) return "unknown";
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1e3));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}
function excerpt(text, limit = 96) {
  const first = text.split("\n")[0]?.trim() ?? "";
  return first.length > limit ? `${first.slice(0, limit - 1)}\u2026` : first;
}
function stableName(handle) {
  return handle.startsWith("@") ? handle.slice(1) : handle;
}
function roomLabel(roomId) {
  return roomId.startsWith("#") ? roomId : `#${roomId}`;
}
function ctaFor(peer) {
  const consent = peer.consent ?? "none";
  switch (consent) {
    case "allowed":
      return { label: "Share Show", disabled: false };
    case "pending_outgoing":
      return { label: "Requested", disabled: true };
    case "pending_incoming":
      return { label: "Accept", disabled: false };
    case "none":
      return { label: "Connect", disabled: false };
    case "blocked":
      return { note: "Blocked by this peer" };
    case "pending_curated":
      return { label: "Request", disabled: true, title: "needs curator approval" };
    case "closed":
      return { note: "This node is not accepting requests" };
    case "absent":
      return null;
    case "unavailable":
      return { label: "Unavailable", disabled: true, title: "fail-closed" };
  }
}
function gatedCta(peer) {
  const cta = ctaFor(peer);
  if (cta === null || "note" in cta) return cta;
  if (peer.claimedOnly) return { ...cta, disabled: true, title: "waiting for identity resolution" };
  return cta;
}
function createPeopleUi(root, deps) {
  const state = {
    rooms: null,
    roster: null,
    meta: null,
    inbox: null,
    scheduler: null,
    schedulerUnavailable: false,
    delegation: null,
    delegationUnavailable: false,
    fetchedAt: 0,
    loading: false,
    kind: "all",
    query: "",
    selectedHandle: null,
    scope: null,
    collapsed: /* @__PURE__ */ new Set(),
    preview: null,
    showId: (() => {
      try {
        const raw = new URLSearchParams(location.search).get("show");
        return raw !== null && /^[A-Za-z0-9._-]{1,64}$/.test(raw) ? raw : null;
      } catch {
        return null;
      }
    })(),
    sending: false,
    notice: null,
    spoolRead: /* @__PURE__ */ new Set(),
    focusRoomId: null,
    focusError: null,
    focusBusy: false
  };
  let destroyed = false;
  let focusBootPending = true;
  let pendingFocusPeer = null;
  let focusFilter = false;
  let authFailed = false;
  const authReady = (async () => {
    if (typeof location === "undefined" || typeof history === "undefined") return;
    const match = /^#token=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (match === null) return;
    const token = match[1];
    history.replaceState(null, "", location.pathname);
    const runtime = globalThis;
    const fetchFn = runtime.fetch;
    if (typeof fetchFn !== "function") {
      authFailed = true;
      return;
    }
    try {
      const response = await fetchFn("/auth/exchange", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token })
      });
      if (!response.ok) authFailed = true;
    } catch {
      authFailed = true;
    }
  })();
  const joinedRooms = () => (state.rooms?.rooms ?? []).filter((room) => room.joined);
  const mode = () => {
    if (authFailed) return "signed-out";
    if (state.rooms === null && state.roster === null) return "signed-out";
    if (state.meta?.rooms === "off" && state.rooms === null) return "signed-out";
    if (state.rooms?.state === "degraded") return "offline";
    if (state.rooms?.state === "off" && state.rooms.rooms.length > 0) return "offline";
    if (state.roster?.state === "degraded" || state.meta?.rooms === "degraded") return "degraded";
    if (state.rooms?.state === "off" || state.meta?.rooms === "off") return "signed-out";
    if (state.roster?.state === "off" && state.rooms === null) return "signed-out";
    if (joinedRooms().length === 0) return "no-room";
    return "online";
  };
  const peopleVisible = () => {
    const current = mode();
    return current === "online" || current === "no-room";
  };
  const allPeers = () => state.roster?.peers ?? [];
  const onlineCount = () => allPeers().filter((peer) => peer.live && !peer.claimedOnly).length;
  const filteredPeers = () => {
    if (!peopleVisible()) return [];
    let peers = allPeers();
    if (mode() === "no-room") peers = peers.filter((peer) => peer.claimedOnly);
    if (state.kind === "humans") peers = peers.filter((peer) => peer.kind === "human");
    if (state.kind === "agents") peers = peers.filter((peer) => peer.kind === "agent");
    const query = state.query.trim().toLowerCase();
    if (query !== "") {
      peers = peers.filter(
        (peer) => `${peer.handle} ${peer.context ?? ""}`.toLowerCase().includes(query)
      );
    }
    return peers;
  };
  const groups = () => {
    const peers = filteredPeers();
    const online = peers.filter((peer) => peer.live && !peer.claimedOnly);
    const claimed = peers.filter((peer) => peer.claimedOnly);
    const lastSeen = peers.filter((peer) => !peer.live && !peer.claimedOnly);
    const out = [{ key: "online", label: "Online", peers: online }];
    if (claimed.length > 0) out.push({ key: "claimed", label: "Claimed from spool", peers: claimed });
    out.push({ key: "lastSeen", label: "Last seen", peers: lastSeen });
    return out;
  };
  const visiblePeers = () => {
    const out = [];
    for (const group of groups()) {
      if (state.collapsed.has(group.key)) continue;
      out.push(...group.peers);
    }
    return out;
  };
  const selectedPeer = () => visiblePeers().find((peer) => peer.handle === state.selectedHandle) ?? null;
  const inboxMessages = () => (state.inbox?.messages ?? []).filter(isInboxMessage);
  const scopedMessages = () => {
    const messages = inboxMessages();
    if (state.scope?.kind === "sender") return messages.filter((m) => m.from === state.scope?.value);
    return messages;
  };
  const isMessageUnread = (message) => message.read !== true && !state.spoolRead.has(message.seq);
  const spoolState = () => {
    switch (state.inbox?.state) {
      case "live":
        return "LIVE";
      case "cached":
        return "CACHED";
      default:
        return "UNAVAILABLE";
    }
  };
  const postJson = async (path, body) => {
    const runtime = globalThis;
    const fetchFn = runtime.fetch;
    if (typeof fetchFn === "function") {
      const response = await fetchFn(path, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!response.ok) throw new Error(`POST ${path} failed: ${response.status}`);
      if (response.status === 204) return void 0;
      return response.json().catch(() => void 0);
    }
    return deps.fetchJson(path);
  };
  const refresh = async () => {
    if (destroyed) return;
    state.loading = true;
    if (state.rooms === null && state.roster === null) render();
    await authReady;
    if (destroyed) return;
    if (authFailed) {
      state.loading = false;
      render();
      return;
    }
    const [roomsResult, rosterResult, metaResult, inboxResult, schedulerResult, delegationResult] = await Promise.allSettled([
      deps.fetchJson(ROUTE.rooms),
      deps.fetchJson(ROUTE.roster),
      deps.fetchJson(ROUTE.meta),
      deps.fetchJson(ROUTE.inbox),
      deps.fetchJson(SCHEDULER_ROUTES.state),
      deps.fetchJson(DELEGATION_ROUTES.state)
    ]);
    if (destroyed) return;
    state.rooms = roomsResult.status === "fulfilled" ? asRoomSnapshot(roomsResult.value) : null;
    state.roster = rosterResult.status === "fulfilled" ? asRosterSnapshot(rosterResult.value) : null;
    state.meta = metaResult.status === "fulfilled" ? asMeta(metaResult.value) : null;
    state.inbox = inboxResult.status === "fulfilled" ? asInboxSnapshot(inboxResult.value) : null;
    if (schedulerResult.status === "fulfilled") {
      const scheduler = asSchedulerSnapshot(schedulerResult.value);
      state.scheduler = scheduler;
      state.schedulerUnavailable = scheduler === null;
    } else {
      state.scheduler = null;
      state.schedulerUnavailable = httpStatus(schedulerResult.reason) !== 404;
    }
    if (delegationResult.status === "fulfilled") {
      const delegation = asDelegationSnapshot(delegationResult.value);
      state.delegation = delegation;
      state.delegationUnavailable = delegation === null;
    } else {
      state.delegation = null;
      state.delegationUnavailable = httpStatus(delegationResult.reason) !== 404;
    }
    if (focusBootPending) {
      focusBootPending = false;
      try {
        const focus = asFocusState(await deps.fetchJson(ROUTE.focus));
        state.focusRoomId = focus?.roomId ?? null;
        state.focusError = null;
      } catch {
        state.focusRoomId = null;
        state.focusError = "stream unavailable";
      }
      if (destroyed) return;
    }
    state.fetchedAt = Date.now();
    state.loading = false;
    render();
  };
  const openPreview = (peer) => {
    const cta = gatedCta(peer);
    if (cta === null || "note" in cta || cta.disabled) return;
    if (!peopleVisible()) return;
    const scopeRoom = state.scope?.kind === "room" ? joinedRooms().find((room) => room.roomId === state.scope?.value) : void 0;
    const roomId = scopeRoom?.roomId ?? joinedRooms()[0]?.roomId ?? null;
    const handle = stableName(peer.handle);
    const prompt = roomId === null ? `Join a room to receive the VizShow shared with @${handle}.` : `Open the ${roomLabel(roomId)} room stream to view the VizShow shared with @${handle}.`;
    state.selectedHandle = peer.handle;
    state.scope = { kind: "sender", value: peer.handle };
    state.preview = { peer, roomId, prompt };
    render();
  };
  const closePreview = () => {
    state.preview = null;
  };
  const clearSelection = () => {
    state.preview = null;
    state.selectedHandle = null;
    state.scope = null;
    state.notice = null;
  };
  const toggleRead = () => {
    const target = scopedMessages().filter(isMessageUnread).sort((a, b) => b.seq - a.seq)[0];
    if (target === void 0) return;
    state.spoolRead.add(target.seq);
    render();
  };
  const moveSelection = (delta) => {
    const peers = visiblePeers();
    if (peers.length === 0) return;
    const current = peers.findIndex((peer2) => peer2.handle === state.selectedHandle);
    const next = current === -1 ? delta > 0 ? 0 : peers.length - 1 : (current + delta + peers.length) % peers.length;
    const peer = peers[next];
    if (peer === void 0) return;
    state.selectedHandle = peer.handle;
    state.scope = { kind: "sender", value: peer.handle };
    pendingFocusPeer = peer.handle;
    render();
  };
  const selectPeer = (handle) => {
    state.selectedHandle = handle;
    state.scope = { kind: "sender", value: handle };
    state.preview = null;
    render();
  };
  const selectRoom = (roomId) => {
    state.selectedHandle = null;
    state.scope = state.scope?.kind === "room" && state.scope.value === roomId ? null : { kind: "room", value: roomId };
    state.preview = null;
    render();
  };
  const applyFocus = async (roomId) => {
    if (roomId !== null && !FOCUS_ROOM_ID_PATTERN.test(roomId)) return;
    if (state.focusBusy) return;
    state.focusBusy = true;
    try {
      const request = { roomId };
      const focus = asFocusState(await postJson(ROUTE.focus, request));
      state.focusRoomId = focus !== null ? focus.roomId : roomId;
      state.focusError = null;
      if (roomId !== null) {
        state.scope = { kind: "room", value: roomId };
        state.selectedHandle = null;
        state.preview = null;
      }
    } catch {
      state.focusError = "stream unavailable";
    } finally {
      state.focusBusy = false;
      if (!destroyed) render();
    }
  };
  const toggleFocus = (roomId) => {
    if (!FOCUS_ROOM_ID_PATTERN.test(roomId)) return;
    void applyFocus(state.focusRoomId === roomId ? null : roomId);
  };
  const joinRoom = async (roomId) => {
    if (mode() !== "online" && mode() !== "no-room") return;
    try {
      await postJson(ROUTE.join(roomId), {});
      await refresh();
    } catch {
      state.notice = "join failed";
      render();
    }
  };
  const promptSharesAllowed = () => state.meta?.sharing?.promptShares === true;
  const sendPreview = async () => {
    const preview = state.preview;
    if (preview === null || preview.roomId === null || state.sending) return;
    if (!peopleVisible()) return;
    if (state.showId === null) return;
    state.sending = true;
    render();
    const body = promptSharesAllowed() ? {
      text: `VizShow share for @${stableName(preview.peer.handle)}`,
      class: "notice",
      annotation: { kind: "share", prompt: preview.prompt, output: { ref: `vizshow:${state.showId}` } }
    } : {
      text: `show reference ${state.showId} for @${stableName(preview.peer.handle)}`,
      class: "notice",
      annotation: { kind: "share", output: { ref: `vizshow:${state.showId}` } }
    };
    try {
      await postJson(ROUTE.send(preview.roomId), body);
      state.preview = null;
      state.notice = "shared";
      await refresh();
    } catch {
      state.notice = "send failed";
    } finally {
      state.sending = false;
      if (!destroyed) render();
    }
  };
  const toggleSchedulerPause = async () => {
    const current = state.scheduler;
    if (current === null || current.state === "off") return;
    const paused = !current.paused;
    try {
      const next = asSchedulerSnapshot(await postJson(SCHEDULER_ROUTES.pause, { paused }));
      if (next !== null) {
        state.scheduler = next;
        state.schedulerUnavailable = false;
      } else {
        await refresh();
      }
    } catch {
      await refresh();
    }
    if (!destroyed) render();
  };
  const runSchedulerRule = async (id, mode2) => {
    const rule = state.scheduler?.rules.find((candidate) => candidate.id === id);
    if (rule === void 0) return;
    if (mode2 === "publish" && !rule.dryRunCompleted) return;
    try {
      const path = mode2 === "dry-run" ? SCHEDULER_ROUTES.dryRun(id) : SCHEDULER_ROUTES.run(id);
      await postJson(path, {});
    } catch {
      state.notice = "scheduler run failed";
      if (!destroyed) render();
      return;
    }
    await refresh();
  };
  const updateDelegationPolicy = async (roomId, mode2) => {
    try {
      const next = asDelegationSnapshot(await postJson(DELEGATION_ROUTES.policy(roomId), { mode: mode2 }));
      if (next !== null) {
        state.delegation = next;
        state.delegationUnavailable = false;
        if (!destroyed) render();
        return;
      }
    } catch {
    }
    await refresh();
  };
  const openClient = () => {
    deps.openExternal(state.meta?.webDoorUrl ?? WEB_DOOR);
  };
  const onClick = (event) => {
    const target = event.target;
    const actionEl = target?.closest("[data-act]");
    if (actionEl === null || actionEl === void 0) return;
    const act = actionEl.dataset.act;
    if (act === "preview") {
      const peer = allPeers().find((candidate) => candidate.handle === actionEl.dataset.peer);
      if (peer !== void 0) openPreview(peer);
      return;
    }
    if (act === "peer") {
      const handle = actionEl.dataset.peer;
      if (handle !== void 0) selectPeer(handle);
      return;
    }
    if (act === "room") {
      const roomId = actionEl.dataset.room;
      if (roomId !== void 0) selectRoom(roomId);
      return;
    }
    if (act === "stream") {
      const roomId = actionEl.dataset.room;
      if (roomId !== void 0) toggleFocus(roomId);
      return;
    }
    if (act === "join") {
      const roomId = actionEl.dataset.room;
      if (roomId !== void 0) void joinRoom(roomId);
      return;
    }
    if (act === "chip") {
      const filter = actionEl.dataset.filter;
      if (filter === "all" || filter === "humans" || filter === "agents" || filter === "h+a") {
        state.kind = filter;
        render();
      }
      return;
    }
    if (act === "group") {
      const group = actionEl.dataset.group;
      if (group === void 0) return;
      if (state.collapsed.has(group)) state.collapsed.delete(group);
      else state.collapsed.add(group);
      render();
      return;
    }
    if (act === "scope-clear") {
      state.scope = null;
      state.selectedHandle = null;
      render();
      return;
    }
    if (act === "refresh") {
      void refresh();
      return;
    }
    if (act === "sched-pause") {
      void toggleSchedulerPause();
      return;
    }
    if (act === "sched-dry") {
      const id = actionEl.dataset.rule;
      if (id !== void 0) void runSchedulerRule(id, "dry-run");
      return;
    }
    if (act === "sched-run") {
      const id = actionEl.dataset.rule;
      if (id !== void 0) void runSchedulerRule(id, "publish");
      return;
    }
    if (act === "send") {
      void sendPreview();
      return;
    }
    if (act === "cancel") {
      closePreview();
      render();
      return;
    }
    if (act === "open-client") {
      event.preventDefault();
      openClient();
    }
  };
  const onChange = (event) => {
    const target = event.target;
    if (target === null || target.dataset.act !== "deleg-mode") return;
    const roomId = target.dataset.room;
    if (roomId === void 0 || !isDelegationMode(target.value)) return;
    void updateDelegationPolicy(roomId, target.value);
  };
  const onInput = (event) => {
    const target = event.target;
    if (target === null || target.dataset.filterInput === void 0) return;
    state.query = target.value;
    focusFilter = true;
    render();
  };
  const onKeyDown = (event) => {
    if (destroyed) return;
    const target = event.target instanceof Element ? event.target : null;
    const typing = target?.tagName === "INPUT" || target?.tagName === "TEXTAREA";
    const interactive = target !== null && target.closest("button, a, input, select, textarea") !== null;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      focusFilter = true;
      render();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      if (state.preview !== null) closePreview();
      else clearSelection();
      render();
      return;
    }
    if (typing || interactive) return;
    if (event.key === "j" || event.key === "J") {
      event.preventDefault();
      moveSelection(1);
      return;
    }
    if (event.key === "k" || event.key === "K") {
      event.preventDefault();
      moveSelection(-1);
      return;
    }
    if (event.key === "Enter") {
      const peer = selectedPeer();
      if (peer !== null) {
        event.preventDefault();
        openPreview(peer);
      }
      return;
    }
    if (event.key === "u" || event.key === "U") {
      event.preventDefault();
      toggleRead();
    }
  };
  const renderHeader = (current) => {
    const count = onlineCount();
    const pill = current !== "signed-out" && current !== "degraded" && current !== "offline" && count > 0 ? `<span class="count-pill" aria-label="${count} online">\xB7 ${count}</span>` : "";
    const overflow = current === "signed-out" ? "" : '<button class="overflow" type="button" aria-label="More actions">\u22EF</button>';
    return `<header class="pane-header"><span class="pane-title">People</span>${pill}${overflow}</header>`;
  };
  const renderRooms = (current) => {
    const rooms = (state.rooms?.rooms ?? []).slice().sort((a, b) => a.roomId.localeCompare(b.roomId));
    const joined = rooms.filter((room) => room.joined).length;
    const cached = current === "offline";
    const roomRows = rooms.map((room) => {
      const unread = room.unread;
      const sync = cached ? "cached" : room.sync === "live" ? "synced" : room.sync;
      const selected = state.scope?.kind === "room" && state.scope.value === room.roomId;
      const focused = state.focusRoomId === room.roomId;
      const unreadPill = unread > 0 ? `<span class="unread-badge">${unread}</span>` : "";
      const stream = `<button class="stream${focused ? " streaming" : ""}" type="button" data-act="stream" data-room="${esc(room.roomId)}" aria-pressed="${focused}" title="${focused ? "Stop focusing this stream" : "Focus this stream"}">${focused ? "streaming" : "\u25B6 stream"}</button>`;
      const join = room.joined ? "" : `<button class="join" type="button" data-act="join" data-room="${esc(room.roomId)}"${current === "online" || current === "no-room" ? "" : ' disabled title="nothing joins while cached"'}>join</button>`;
      return `<div class="room-row${selected ? " selected" : ""}${focused ? " streaming" : ""}" role="row" data-act="room" data-room="${esc(room.roomId)}">
          <span class="room-chev" aria-hidden="true">\u25B8</span>
          <span class="room-name">${esc(roomLabel(room.roomId))}</span>
          ${unreadPill}
          <span class="room-sync ${esc(sync)}">${esc(sync)}</span>
          ${stream}${join}
        </div>`;
    }).join("");
    const hint = rooms.length === 0 ? `<p class="join-hint">/join #room to open your first stream</p>` : "";
    const selectedRoomId = state.scope?.kind === "room" ? state.scope.value : null;
    const streamLines = selectedRoomId === null ? [] : (state.rooms?.lines[selectedRoomId] ?? []).slice(-5);
    const roomStream = selectedRoomId === null ? "" : `<div class="room-stream" aria-label="Room stream ${esc(roomLabel(selectedRoomId))}">${state.focusRoomId === selectedRoomId ? `<p class="room-focus-notice">now streaming ${esc(roomLabel(selectedRoomId))} \xB7 frames are shown above, never sent to the model</p>` : ""}${streamLines.length === 0 ? '<p class="spool-empty">No room lines in this stream.</p>' : streamLines.map(
      (line) => `<div class="room-line"><span class="room-line-from">@${esc(stableName(line.from))}</span><span class="room-line-text">${esc(line.text.replace(/\n/g, " \xB7 "))}</span></div>`
    ).join("")}</div>`;
    const networkNote = cached ? "cached tree \xB7 nothing sends offline" : `plane \xB7 nats \xB7 ${joined} joined`;
    return `<section class="rooms" aria-label="Networks and rooms">
      <div class="section-title">Networks &amp; rooms</div>
      <div class="network-row">
        <span class="room-chev" aria-hidden="true">\u25BE</span>
        <span class="network-name">vclawhub.com</span>
        <span class="badge nats">nats</span>
        <span class="network-note">${esc(networkNote)}</span>
        <span class="badge">${rooms.length} rooms</span>
      </div>
      ${roomRows}${hint}${roomStream}
    </section>`;
  };
  const renderSchedulerRow = (rule) => {
    const last = rule.lastRun;
    const status = last?.status;
    const statusClass = status === void 0 ? "none" : status === "failed" ? "failed danger" : status;
    const error = status === "failed" && typeof last?.error === "string" && last.error !== "" ? `<span class="sched-error">${esc(last.error)}</span>` : "";
    const runAttrs = rule.dryRunCompleted ? "" : ' disabled title="dry-run required"';
    return `<div class="sched-row${rule.enabled ? "" : " disabled"}" data-rule-row="${esc(rule.id)}">
      <div class="sched-line sched-line-main">
        <span class="sched-name">${esc(rule.name)}</span>
        <span class="sched-pill ${rule.enabled ? "enabled" : "off"}">${rule.enabled ? "enabled" : "disabled"}</span>
      </div>
      <div class="sched-line sched-line-meta">
        <span class="sched-trigger">${esc(triggerLabel(rule.trigger))}</span>
        <span class="sched-room">${esc(roomLabel(rule.targetRoom))}</span>
        <span class="sched-run ${statusClass}" title="${esc(status ?? "never run")}">${esc(status ?? "\u2014")}</span>
        <span class="sched-actions">
          <button class="sched-btn" type="button" data-act="sched-dry" data-rule="${esc(rule.id)}">dry-run</button>
          <button class="sched-btn run" type="button" data-act="sched-run" data-rule="${esc(rule.id)}"${runAttrs}>run</button>
        </span>
      </div>
      ${error}
    </div>`;
  };
  const renderScheduler = () => {
    const scheduler = state.scheduler;
    if (scheduler === null || scheduler.state === "off") return "";
    const indexedAt = scheduler.index.lastIndexedAt;
    const indexedMs = indexedAt === void 0 ? Number.NaN : Date.parse(indexedAt);
    const lastIndexed = Number.isNaN(indexedMs) ? "never" : `${relative(indexedMs)} ago`;
    const rows = scheduler.rules.length === 0 ? '<div class="sched-empty">no rules configured</div>' : scheduler.rules.map(renderSchedulerRow).join("");
    return `<section class="scheduler" aria-label="Scheduler">
      <div class="section-title">Scheduler \xB7 ${scheduler.rules.length} rules</div>
      <div class="sched-head">
        <span class="sched-index">index \xB7 ${scheduler.index.documents} documents \xB7 last ${esc(lastIndexed)}</span>
        <button class="sched-pause" type="button" data-act="sched-pause" aria-pressed="${scheduler.paused}">${scheduler.paused ? "resume all" : "pause all"}</button>
      </div>
      <div class="sched-table">${rows}</div>
    </section>`;
  };
  const renderDelegation = () => {
    const delegation = state.delegation;
    if (delegation === null || delegation.state === "off") return "";
    const policies = delegation.policies.slice().sort((a, b) => a.roomId.localeCompare(b.roomId));
    const modeOptions = (selected) => [
      ["off", "Off"],
      ["observer", "Observer"],
      ["copilot", "Co-Pilot"],
      ["autonomous", "Autonomous"]
    ].map(
      ([value, label]) => `<option value="${value}"${selected === value ? " selected" : ""}>${label}</option>`
    ).join("");
    const rows = policies.length === 0 ? '<div class="deleg-empty">no room policies</div>' : policies.map((policy) => {
      const caps = policy.mode === "autonomous" ? `<span class="deleg-caps">\u2264 ${policy.caps.turnsPerHour}/h turns \xB7 \u2264 ${policy.caps.publishesPerHour}/h publishes</span>` : "";
      return `<div class="deleg-row" data-deleg-row="${esc(policy.roomId)}">
                <span class="deleg-room">${esc(roomLabel(policy.roomId))}</span>
                <select class="deleg-select" data-act="deleg-mode" data-room="${esc(policy.roomId)}" aria-label="Delegation policy for ${esc(roomLabel(policy.roomId))}">${modeOptions(policy.mode)}</select>
                <span class="deleg-tools">${esc(delegationToolsLabel(policy.mode))}</span>
                ${caps}
              </div>`;
    }).join("");
    const auditRows = delegation.audit.slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 10);
    const audit = auditRows.length === 0 ? '<div class="deleg-empty">no audit lines</div>' : auditRows.map((entry) => {
      const pillClass = entry.outcome === "refused" ? "failed" : entry.outcome;
      const detail = entry.detail === void 0 ? "" : `<span class="deleg-detail">${esc(entry.detail)}</span>`;
      return `<div class="deleg-audit-row">
                <span class="deleg-time">${esc(clockTime(entry.at))}</span>
                <span class="deleg-tool">${esc(DELEGATION_TOOL_SHORT[entry.tool])}</span>
                <span class="deleg-sep" aria-hidden="true">\xB7</span>
                <span class="deleg-room">${esc(roomLabel(entry.roomId))}</span>
                <span class="deleg-sep" aria-hidden="true">\xB7</span>
                <span class="deleg-pill ${esc(pillClass)}">${esc(entry.outcome)}</span>
                ${detail}
              </div>`;
    }).join("");
    const degraded = delegation.degraded === void 0 ? "" : `<span class="deleg-degraded">${esc(delegation.degraded)}</span>`;
    return `<section class="delegation" aria-label="Delegation">
      <div class="section-title">Delegation \xB7 ${policies.length} rooms</div>
      <div class="deleg-head">
        <span class="deleg-state ${esc(delegation.state)}">${esc(delegation.state)}</span>
        ${degraded}
      </div>
      <div class="deleg-rows">${rows}</div>
      <div class="deleg-audit">
        <div class="deleg-audit-title">audit \xB7 last ${auditRows.length}</div>
        ${audit}
      </div>
    </section>`;
  };
  const peerContext = (peer) => {
    const extra = peer.context !== void 0 && peer.context.trim() !== "" ? ` \xB7 ${peer.context}` : "";
    if (peer.live) return `online${extra}`;
    return `last seen ${relative(peer.lastSeenMs)}${extra}`;
  };
  const renderPeer = (peer) => {
    const selected = state.selectedHandle === peer.handle;
    const tab = selected || state.selectedHandle === null && visiblePeers()[0]?.handle === peer.handle ? "0" : "-1";
    const cta = gatedCta(peer);
    let action = "";
    if (cta !== null && "label" in cta) {
      action = `<button class="cta${cta.disabled ? " disabled" : ""}" type="button" data-act="preview" data-peer="${esc(peer.handle)}"${cta.disabled ? " disabled" : ""}${cta.title === void 0 ? "" : ` title="${esc(cta.title)}"`}>${esc(cta.label)}</button>`;
    } else if (cta !== null) {
      action = `<span class="cta-note">${esc(cta.note)}</span>`;
    }
    return `<div class="peer-row${selected ? " selected" : ""}" role="listitem" tabindex="${tab}" data-act="peer" data-peer="${esc(peer.handle)}"${selected ? ' aria-current="true"' : ""} aria-label="${esc(`${stableName(peer.handle)} ${peer.kind} ${peerContext(peer)}`)}">
      <span class="dot ${peer.live ? "live" : "idle"}" aria-hidden="true"></span>
      <span class="peer-main">
        <span class="peer-handle">@${esc(stableName(peer.handle))}</span>
        <span class="peer-context">${esc(peerContext(peer))}</span>
      </span>
      <span class="kind-badge ${esc(peer.kind)}">${esc(peer.kind)}</span>
      ${action}
    </div>`;
  };
  const renderPeople = () => {
    const chips = [
      { key: "all", label: "All" },
      { key: "humans", label: "Humans" },
      { key: "agents", label: "Agents" },
      { key: "h+a", label: "H+A" }
    ];
    const chipHtml = chips.map(
      (chip) => `<button class="chip${state.kind === chip.key ? " active" : ""}" type="button" data-act="chip" data-filter="${chip.key}" aria-pressed="${state.kind === chip.key}">${chip.label}</button>`
    ).join("");
    const groupHtml = groups().map((group) => {
      const collapsed = state.collapsed.has(group.key);
      const rows = collapsed ? "" : group.peers.map(renderPeer).join("");
      return `<div class="peer-group" role="group" aria-label="${esc(group.label)}">
          <button class="group-header" type="button" data-act="group" data-group="${group.key}" aria-expanded="${!collapsed}">
            <span class="group-chev" aria-hidden="true">${collapsed ? "\u25B8" : "\u25BE"}</span>
            <span>${esc(group.label)} \xB7 ${group.peers.length}</span>
          </button>
          ${rows}
        </div>`;
    }).join("");
    return `<section class="people" aria-label="People">
      <div class="people-caption">Who's online \xB7 ${onlineCount()} online</div>
      <div class="people-controls">
        <input class="filter-input" data-filter-input type="search" placeholder="Filter peers\u2026" aria-label="Filter peers" value="${esc(state.query)}" />
        <div class="chips">${chipHtml}</div>
      </div>
      <p class="filter-hint">kind filter, not presence \xB7 \u2318K focuses the filter</p>
      <div class="peer-groups" role="list">${groupHtml}</div>
    </section>`;
  };
  const renderCards = () => {
    const messages = scopedMessages().slice().sort((a, b) => a.seq - b.seq);
    if (messages.length === 0) return '<p class="spool-empty">No messages in this scope.</p>';
    let newRuleDue = messages.some(isMessageUnread);
    const parts = [];
    for (const message of messages) {
      const unread = isMessageUnread(message);
      if (newRuleDue && unread) {
        parts.push('<div class="new-rule" role="separator"><span>new</span></div>');
        newRuleDue = false;
      }
      const sender = (message.from ?? message.fromName ?? "").trim();
      const body = (message.body ?? "").trim();
      const subject = (message.subject ?? "").trim();
      const title = subject !== "" ? subject : excerpt(body);
      const senderLabel = sender === "" ? "unknown sender" : `@${stableName(sender)}`;
      parts.push(`<article class="card${unread ? " unread" : ""}" data-inbox-seq="${message.seq}">
        <div class="card-meta">
          <span class="sender">${esc(senderLabel)}</span>
          <span class="asserted">(asserted)</span>
          <span class="seq">#${message.seq}</span>
          ${unread ? '<span class="unread-pill">unread</span>' : ""}
        </div>
        <p class="card-subject">${esc(title)}</p>
        ${body === "" ? "" : `<p class="card-body">${esc(body)}</p>`}
      </article>`);
    }
    return parts.join("");
  };
  const renderInbox = () => {
    const spool = spoolState();
    const snapshot = state.inbox;
    const messages = inboxMessages();
    const scoped = scopedMessages();
    const unread = messages.filter(isMessageUnread).length;
    const lastSeq = snapshot?.lastSeq ?? 0;
    const scopeChip = state.scope?.kind === "sender" ? `<div class="scope-row"><button class="scope-chip" type="button" data-act="scope-clear">from @${esc(stableName(state.scope.value))} <span aria-hidden="true">\u2715</span></button><span class="scope-count">${scoped.length} of ${messages.length} shown</span><span class="scope-hint">Esc clears</span></div>` : "";
    const refreshButton = '<button class="refresh" type="button" data-act="refresh" aria-label="Refresh spool">\u21BB</button>';
    const notes = [];
    if (spool === "UNAVAILABLE") {
      notes.push('<p class="spool-empty">VClaw Inbox unavailable \u2014 connect /vclaw to receive messages.</p>');
    }
    if (spool === "CACHED") {
      notes.push('<p class="retention">older entries may be gone after rotation</p>');
    }
    if (snapshot?.warning !== void 0 && snapshot.warning !== "") {
      notes.push(`<p class="retention">${esc(snapshot.warning)}</p>`);
    }
    if (snapshot?.expiredThrough !== void 0) {
      notes.push(`<p class="retention">entries through seq ${snapshot.expiredThrough} are no longer retained</p>`);
    }
    if (spool === "CACHED") {
      notes.push('<p class="cached-note">cached spool stays readable \xB7 sending is closed</p>');
    }
    return `<section class="inbox" aria-label="VClaw Inbox">
      <div class="inbox-header">
        <span class="inbox-title">VClaw Inbox</span>
        <span class="spool-state ${spool.toLowerCase()}">${spool}</span>
        <span class="inbox-counts">${messages.length} messages \xB7 ${unread} unread \xB7 last seq ${lastSeq}</span>
        ${refreshButton}
      </div>
      ${scopeChip}
      <div class="cards" aria-live="polite">${spool === "UNAVAILABLE" ? "" : renderCards()}</div>
      ${notes.join("")}
    </section>`;
  };
  const renderPreview = () => {
    const preview = state.preview;
    if (preview === null) return "";
    const withPrompt = promptSharesAllowed();
    const bytes = new TextEncoder().encode(preview.prompt).length;
    const canSend = preview.roomId !== null && state.showId !== null && !state.sending && peopleVisible() && spoolState() !== "CACHED";
    const target = preview.roomId === null ? "no room joined" : roomLabel(preview.roomId);
    const sendTitle = state.showId === null ? "open a show first" : void 0;
    const body = withPrompt ? `<p class="preview-label">prompt (room data)</p>
      <textarea class="preview-prompt-input" data-act="prompt-input" rows="3" aria-label="Prompt to share">${esc(preview.prompt)}</textarea>
      <p class="preview-meta">${bytes} / 8192 B \xB7 target ${esc(target)}</p>
      <p class="preview-warning">readable by members \xB7 replayable \xB7 not revocable</p>` : `<p class="preview-note" role="note">Prompt sharing requires sig2 \u2014 not available yet. This share sends a show reference only.</p>
      <p class="preview-meta">reference ${state.showId === null ? "\u2014" : esc(state.showId)} \xB7 target ${esc(target)}</p>
      <p class="preview-warning">readable by members \xB7 replayable \xB7 not revocable</p>`;
    return `<div class="preview" role="dialog" aria-label="Share preview">
      <div class="preview-head"><span>Share Show \xB7 @${esc(stableName(preview.peer.handle))}</span><button class="preview-close" type="button" data-act="cancel" aria-label="Close preview">\u2715</button></div>
      ${body}
      <div class="preview-actions">
        <button class="cancel" type="button" data-act="cancel">Cancel</button>
        <button class="send" type="button" data-act="send"${sendTitle === void 0 ? "" : ` title="${sendTitle}"`}${canSend ? "" : " disabled"}>Send</button>
      </div>
    </div>`;
  };
  const renderFooter = (current) => {
    const online = onlineCount();
    const refreshed = state.fetchedAt === 0 ? "refreshed \u2014" : `refreshed ${Math.max(0, Math.round((Date.now() - state.fetchedAt) / 1e3))}s ago`;
    const door = state.meta?.webDoorUrl ?? WEB_DOOR;
    const focusStatus = state.focusError !== null ? `<span class="focus-status degraded">${esc(state.focusError)}</span>` : state.focusRoomId !== null ? `<span class="focus-status">streaming ${esc(roomLabel(state.focusRoomId))}</span>` : "";
    const schedulerStatus = state.schedulerUnavailable ? '<span class="scheduler-note degraded">scheduler unavailable</span>' : "";
    const delegationStatus = state.delegationUnavailable ? '<span class="delegation-note degraded">delegation unavailable</span>' : "";
    return `<footer class="pane-footer">
      <span class="roster-status">roster \xB7 ${current === "signed-out" || current === "degraded" || current === "offline" ? 0 : online} online \xB7 ${refreshed}</span>
      ${schedulerStatus}
      ${delegationStatus}
      ${focusStatus}
      <a class="web-door" href="${esc(door)}" target="_blank" rel="noopener noreferrer" data-act="open-client">Open full client \u2197</a>
      <span class="web-door-note">web client at arc.vclawhub.com \xB7 not embedded</span>
    </footer>`;
  };
  const renderSignedOut = () => `${renderHeader("signed-out")}
     <div class="banner" role="status">Roster and inbox are unavailable until you sign in.</div>
     ${renderFooter("signed-out")}`;
  const render = () => {
    if (destroyed) return;
    const current = mode();
    let body;
    if (current === "signed-out") {
      body = renderSignedOut();
    } else {
      const banner = current === "degraded" ? '<div class="banner" role="status">Roster unavailable \u2014 connect /vclaw</div>' : "";
      const people = peopleVisible() ? renderPeople() : "";
      body = `${renderHeader(current)}${banner}${renderRooms(current)}${renderScheduler()}${renderDelegation()}${people}${renderInbox()}${renderPreview()}${renderFooter(current)}`;
    }
    root.innerHTML = `<div class="people-pane mode-${current}">${body}</div>`;
    root.dataset.mode = current;
    if (state.notice !== null) {
      const notice = root.querySelector(".people-pane");
      notice?.insertAdjacentHTML("beforeend", `<p class="notice">${esc(state.notice)}</p>`);
    }
    if (focusFilter) {
      focusFilter = false;
      const input = root.querySelector("[data-filter-input]");
      if (input !== null) {
        input.focus();
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
    } else if (pendingFocusPeer !== null) {
      const peer = pendingFocusPeer;
      pendingFocusPeer = null;
      const row = root.querySelector(`[data-peer="${peer}"]`);
      row?.focus();
    }
  };
  root.addEventListener("click", onClick);
  root.addEventListener("change", onChange);
  root.addEventListener("input", onInput);
  document.addEventListener("keydown", onKeyDown);
  render();
  return {
    refresh,
    destroy() {
      destroyed = true;
      root.removeEventListener("click", onClick);
      root.removeEventListener("change", onChange);
      root.removeEventListener("input", onInput);
      document.removeEventListener("keydown", onKeyDown);
      root.innerHTML = "";
      delete root.dataset.mode;
    }
  };
}
async function readSameOrigin(path) {
  const runtime = globalThis;
  const fetchFn = runtime.fetch;
  if (typeof fetchFn !== "function") throw new Error("fetch unavailable");
  const response = await fetchFn(path, {
    credentials: "same-origin",
    headers: { accept: "application/json" }
  });
  if (!response.ok) {
    const error = new Error(`${path} \u2192 ${response.status}`);
    error.status = response.status;
    throw error;
  }
  if (response.status === 204) return void 0;
  return response.json();
}
function autoMount() {
  if (typeof document === "undefined") return;
  const root = document.getElementById("root");
  if (root === null || root.dataset.peopleMounted !== void 0) return;
  root.dataset.peopleMounted = "1";
  const ui = createPeopleUi(root, {
    fetchJson: readSameOrigin,
    openExternal(url) {
      window.open(url, "_blank", "noopener");
    }
  });
  void ui.refresh();
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", autoMount, { once: true });
  else autoMount();
}
export {
  createPeopleUi
};
