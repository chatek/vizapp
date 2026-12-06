// src/extension.ts
import { connect } from "node:net";
import { randomUUID } from "node:crypto";
var CATALOG_ID = "https://vizmaster.app/a2ui/catalog/v1";
var COMPONENTS = 14;
var PEOPLE_FOCUS_SOCKET_ENV = "VIZMASTER_PEOPLE_FOCUS_SOCKET";
var ROOM_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
var SURFACE_ID_PATTERN = /^[A-Za-z0-9._-]+$/;
var EMISSION_TIMEOUT_MS = 5e3;
var MAX_REPLY_BYTES = 64 * 1024;
function validateEmitParams(params) {
  if (typeof params?.roomId !== "string" || !ROOM_ID_PATTERN.test(params.roomId)) return "invalid_room";
  if (typeof params?.surfaceId !== "string" || !SURFACE_ID_PATTERN.test(params.surfaceId)) return "invalid_surface_id";
  if (!Array.isArray(params?.messages) || params.messages.length === 0) return "invalid_messages";
  if (!params.messages.every((message) => typeof message === "object" && message !== null && !Array.isArray(message))) {
    return "invalid_messages";
  }
  return null;
}
function emitFailure(error) {
  return {
    content: [{ type: "text", text: `vclaw_a2ui_emit failed: ${error}` }],
    details: { ok: false, error }
  };
}
function sendA2uiEmission(socketPath, params) {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  const id = randomUUID();
  const line = `${JSON.stringify({ op: "a2ui", id, roomId: params.roomId, surfaceId: params.surfaceId, messages: params.messages })}
`;
  let socket;
  let buffer = "";
  let settled = false;
  const finish = (outcome) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    socket.destroy();
    resolve(outcome);
  };
  const timer = setTimeout(() => finish({ ok: false, error: "a2ui_unavailable" }), EMISSION_TIMEOUT_MS);
  try {
    socket = connect(socketPath);
  } catch {
    clearTimeout(timer);
    resolve({ ok: false, error: "a2ui_unavailable" });
    return promise;
  }
  socket.setEncoding("utf8");
  socket.on("connect", () => {
    try {
      socket.write(line);
    } catch {
      finish({ ok: false, error: "a2ui_unavailable" });
    }
  });
  socket.on("data", (chunk) => {
    buffer += chunk;
    if (buffer.length > MAX_REPLY_BYTES) return finish({ ok: false, error: "a2ui_unavailable" });
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const replyLine = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
      if (replyLine.length === 0) continue;
      let reply;
      try {
        reply = JSON.parse(replyLine);
      } catch {
        continue;
      }
      const record = typeof reply === "object" && reply !== null ? reply : {};
      if (record.op !== "a2ui-result" || record.id !== id) continue;
      if (record.ok === true) {
        finish({
          ok: true,
          surfaceId: typeof record.surfaceId === "string" ? record.surfaceId : params.surfaceId,
          frameId: typeof record.frameId === "string" ? record.frameId : void 0
        });
      } else {
        finish({ ok: false, error: typeof record.error === "string" ? record.error : "a2ui_failed" });
      }
      return;
    }
  });
  socket.on("error", () => finish({ ok: false, error: "a2ui_unavailable" }));
  socket.on("close", () => finish({ ok: false, error: "a2ui_unavailable" }));
  return promise;
}
var STATUS = [
  `A2UI ${CATALOG_ID}`,
  `${COMPONENTS} components \xB7 protocol 1.0 \xB7 flag VIZMASTER_A2UI (default off)`,
  "Composer: `vclaw_a2ui_emit` publishes one read-only surface through the focus socket.",
  "Preview: run `npm run dev` in MiniApp/a2ui, then open the printed URL."
].join("\n");
function a2uiExtension(api) {
  api.on("session_start", (_event, ctx) => {
    ctx.ui.notify("A2UI contract package loaded \u2014 /a2ui for status", "info");
  });
  api.registerCommand("a2ui", {
    description: "Show the A2UI catalog and preview status",
    handler: (_args, ctx) => ctx.ui.notify(STATUS, "info")
  });
  api.registerTool({
    name: "vclaw_a2ui_catalog",
    label: "A2UI catalog",
    description: "Return the pinned VizMaster A2UI catalog id and component count. Read-only.",
    parameters: api.zod.object({}),
    async execute() {
      return {
        content: [{ type: "text", text: `catalog=${CATALOG_ID}
components=${COMPONENTS}
protocol=1.0` }],
        details: { catalogId: CATALOG_ID, components: COMPONENTS, protocol: "1.0", stage: "P0" }
      };
    }
  });
  api.registerTool({
    name: "vclaw_a2ui_emit",
    label: "A2UI emit surface",
    description: "Author and publish ONE read-only A2UI surface (createSurface + updateComponents etc.) into a VizMaster room. The batch must form exactly one surface whose id equals surfaceId; main validates and refuses anything else. Read-only authoring: no actions are executed and no consent state is touched.",
    parameters: api.zod.object({
      roomId: { type: "string", description: "Target room id ([A-Za-z0-9._-]{1,64})" },
      surfaceId: { type: "string", description: "Surface id the batch forms ([A-Za-z0-9._-]+)" },
      messages: { type: "array", description: 'A2UI v1.0 wire messages (version "1.0", exactly one kind key each)' }
    }),
    async execute(_toolCallId, params) {
      const input = params;
      const invalid = validateEmitParams(input);
      if (invalid !== null) return emitFailure(invalid);
      const socketPath = process.env[PEOPLE_FOCUS_SOCKET_ENV];
      if (typeof socketPath !== "string" || socketPath.length === 0) return emitFailure("a2ui_disabled");
      const outcome = await sendA2uiEmission(socketPath, {
        roomId: input.roomId,
        surfaceId: input.surfaceId,
        messages: input.messages
      });
      if (!outcome.ok) return emitFailure(outcome.error ?? "a2ui_failed");
      const text = `published surface ${outcome.surfaceId} as frame ${outcome.frameId}`;
      return {
        content: [{ type: "text", text }],
        details: { ok: true, surfaceId: outcome.surfaceId, frameId: outcome.frameId }
      };
    }
  });
}
export {
  a2uiExtension as default,
  sendA2uiEmission
};
