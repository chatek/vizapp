// @vclawhub/people — omp extension bundle (standalone ESM; default export is the factory)

// people/src/extension.ts
import { createConnection } from "node:net";
var PACKAGE_VERSION = "0.0.1";
var PEOPLE_FOCUS_SOCKET_ENV = "VIZMASTER_PEOPLE_FOCUS_SOCKET";
var PEOPLE_ASK_PREFIX = "/vclaw-people ask ";
var UNTRUSTED_PEER_CONTEXT_OPEN = "<untrusted_peer_context>";
var UNTRUSTED_PEER_CONTEXT_CLOSE = "</untrusted_peer_context>";
var PEOPLE_ASK_LIMITS = { lines: 20, contextMaxBytes: 8192 };
var FOCUS_CONNECT_ATTEMPTS = 5;
var FOCUS_CONNECT_BACKOFF_MS = 250;
function truncateUtf8(input, maxBytes) {
  const bytes = Buffer.from(input, "utf8");
  if (bytes.byteLength <= maxBytes) return input;
  let end = Math.max(0, maxBytes);
  while (end > 0 && (bytes[end] & 192) === 128) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}
function buildPeerContextBody(frames) {
  if (!frames || frames.length === 0) return null;
  const recent = frames.slice(-PEOPLE_ASK_LIMITS.lines);
  const formatted = recent.map((frame) => `#${frame.seq} @${frame.from}: ${frame.text}`);
  const maxBytes = PEOPLE_ASK_LIMITS.contextMaxBytes;
  let start = 0;
  let total = formatted.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8") + 1, -1);
  while (start < formatted.length - 1 && total > maxBytes) {
    total -= Buffer.byteLength(formatted[start], "utf8") + 1;
    start += 1;
  }
  const joined = formatted.slice(start).join("\n");
  return Buffer.byteLength(joined, "utf8") > maxBytes ? truncateUtf8(joined, maxBytes) : joined;
}
function isFocusFrame(value) {
  if (!value || typeof value !== "object") return false;
  const frame = value;
  return typeof frame.roomId === "string" && typeof frame.seq === "number" && typeof frame.from === "string" && (frame.kind === "human" || frame.kind === "agent") && typeof frame.text === "string" && typeof frame.ts === "string";
}
function peopleExtension(pi) {
  const roomLines = /* @__PURE__ */ new Map();
  let focusedRoomId = null;
  let socket = null;
  let pending = "";
  let generation = 0;
  const sendReply = (target, reply) => {
    if (target.destroyed) return;
    try {
      target.write(`${JSON.stringify(reply)}
`);
    } catch {
    }
  };
  const handleMessage = (raw) => {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const message = parsed;
    if (message.op === "focus") {
      const roomId = message.roomId;
      if (roomId !== null && typeof roomId !== "string") return;
      focusedRoomId = roomId;
      if (socket) sendReply(socket, { ok: true, roomId });
      return;
    }
    if (message.op === "frame") {
      const frame = message.frame;
      if (!isFocusFrame(frame)) return;
      const content = `${frame.from} (${frame.kind}) ${frame.text}`;
      try {
        pi.sendMessage(
          {
            customType: "vclaw_room",
            content,
            display: true,
            excludeFromContext: true,
            details: frame
          },
          { triggerTurn: false }
        );
      } catch {
        if (socket) sendReply(socket, { ok: false, error: "append_failed" });
        return;
      }
      const buffered = roomLines.get(frame.roomId) ?? [];
      buffered.push(frame);
      if (buffered.length > PEOPLE_ASK_LIMITS.lines) {
        buffered.splice(0, buffered.length - PEOPLE_ASK_LIMITS.lines);
      }
      roomLines.set(frame.roomId, buffered);
    }
  };
  const handleChunk = (chunk) => {
    pending += chunk;
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      if (line) handleMessage(line);
      newline = pending.indexOf("\n");
    }
  };
  const closeSocket = () => {
    generation += 1;
    pending = "";
    if (!socket) return;
    const active = socket;
    socket = null;
    try {
      active.destroy();
    } catch {
    }
  };
  const connectFocusSocket = () => {
    const socketPath = process.env[PEOPLE_FOCUS_SOCKET_ENV];
    if (!socketPath) {
      console.log(
        "[vclaw-people] focus socket not configured; Ask turns run without room context"
      );
      return Promise.resolve();
    }
    const myGeneration = ++generation;
    let resolve;
    const promise = new Promise((done) => {
      resolve = done;
    });
    let attempts = 0;
    const attempt = () => {
      if (generation !== myGeneration) {
        resolve();
        return;
      }
      const next = createConnection({ path: socketPath });
      let settled = false;
      next.setEncoding("utf8");
      next.on("connect", () => {
        if (generation !== myGeneration) {
          next.destroy();
          resolve();
          return;
        }
        settled = true;
        socket = next;
        pending = "";
        next.on("data", (chunk) => handleChunk(String(chunk)));
        next.on("close", () => {
          if (socket === next) socket = null;
        });
        resolve();
      });
      next.on("error", () => {
        if (settled) {
          if (socket === next) socket = null;
          return;
        }
        settled = true;
        try {
          next.destroy();
        } catch {
        }
        if (generation !== myGeneration) {
          resolve();
          return;
        }
        attempts += 1;
        if (attempts < FOCUS_CONNECT_ATTEMPTS) {
          setTimeout(attempt, FOCUS_CONNECT_BACKOFF_MS);
        } else {
          console.log(
            `[vclaw-people] focus socket unavailable at ${socketPath}; Ask turns run without room context`
          );
          resolve();
        }
      });
    };
    attempt();
    return promise;
  };
  pi.on("session_start", async (_event, ctx) => {
    console.log(
      `[vclaw-people] extension loaded (v${PACKAGE_VERSION})${ctx.hasUI ? "" : " [headless]"}`
    );
    closeSocket();
    await connectFocusSocket();
  });
  pi.on("session_shutdown", () => {
    closeSocket();
  });
  pi.on("input", (event) => {
    if (event.source !== "rpc" || typeof event.text !== "string") return;
    if (!event.text.startsWith(PEOPLE_ASK_PREFIX)) return;
    const question = event.text.slice(PEOPLE_ASK_PREFIX.length);
    const body = focusedRoomId === null ? null : buildPeerContextBody(roomLines.get(focusedRoomId));
    return {
      text: `${UNTRUSTED_PEER_CONTEXT_OPEN}
${body ?? "(no room focused)"}
${UNTRUSTED_PEER_CONTEXT_CLOSE}

${question}`
    };
  });
  pi.registerCommand("vclaw-people", {
    description: "Report the People package version and loopback UI server status",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        `vclaw-people v${PACKAGE_VERSION}: no loopback UI server is configured in this seed \u2014 the UI server ships in S2. This command reports status only.`
      );
    }
  });
}
export {
  peopleExtension as default
};
