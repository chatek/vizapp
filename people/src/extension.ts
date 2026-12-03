/**
 * omp extension entry for the People & Rooms app — S3 click-to-stream.
 *
 * Standalone on purpose: this file is esbuild-bundled to
 * `people/dist/pi-extension/index.bundled.js` and imported by omp, so it must
 * not import from `electron/`. The version comes from the package's library
 * entry, which esbuild bundles alongside this file. The contract constants
 * below are duplicated byte-for-byte from
 * `electron/main/people/focus-contract.ts`; keep the two in sync by hand.
 *
 * The extension owns two seams:
 *  - one Unix-socket client fed by the Electron main process (focus + frames);
 *  - one `input` hook that wraps an Ask turn's peer context exactly once.
 */

import { createConnection, type Socket } from "node:net";
import { VERSION as PACKAGE_VERSION } from "./index";
import {
	DELEGATION_FLAG,
	isDelegationMode,
	registerDelegationTools,
	type DelegationMode,
	type DelegationSocketMessage,
	type DelegationToolDefinition,
	type DelegationToolsApi,
} from "./tools";

// ---------------------------------------------------------------------------
// Contract (duplicated from electron/main/people/focus-contract.ts)
// ---------------------------------------------------------------------------

/** Environment variable carrying the extension's focus-socket path. */
const PEOPLE_FOCUS_SOCKET_ENV = "VIZMASTER_PEOPLE_FOCUS_SOCKET";

/** Control text main sends through the `prompt` RPC for the Ask path. */
const PEOPLE_ASK_PREFIX = "/vclaw-people ask ";

/** Delimiter the extension wraps peer context in before an Ask turn. */
const UNTRUSTED_PEER_CONTEXT_OPEN = "<untrusted_peer_context>";
const UNTRUSTED_PEER_CONTEXT_CLOSE = "</untrusted_peer_context>";

/** Bounds for the Ask wrapper: how many recent lines and bytes ride along. */
const PEOPLE_ASK_LIMITS = { lines: 20, contextMaxBytes: 8192 } as const;

// ---------------------------------------------------------------------------
// Local protocol types (structural mirror of the contract)
// ---------------------------------------------------------------------------

/** One projected frame, as the extension appends it (display-only). */
interface FocusFramePayload {
	roomId: string;
	seq: number;
	from: string;
	kind: "human" | "agent";
	text: string;
	ts: string;
	frameVerified: boolean;
	annotationVerified: boolean | null;
}

/** Extension's reply to `focus` (frames only reply on append failure). */
type FocusSocketReply =
	| { ok: true; roomId: string | null }
	| { ok: false; error: "append_failed" };

// ---------------------------------------------------------------------------
// Minimal omp extension API surface this extension uses
// ---------------------------------------------------------------------------

/** UI surface available to extension handlers. */
interface NotifyUI {
	notify(message: string, type?: "info" | "warning" | "error"): void;
}

/** Context handed to `session_start` handlers and command handlers. */
interface ExtensionContext {
	ui: NotifyUI;
	/** Whether an interactive UI is attached (false in print/SDK mode). */
	hasUI: boolean;
}

/** Fired when the user submits input. */
interface InputEvent {
	type: "input";
	text: string;
	images?: unknown[];
	source: "interactive" | "rpc" | "extension";
}

/** Result from an input event handler. */
interface InputEventResult {
	/** If true, the input was handled and should not continue through normal flow. */
	handled?: boolean;
	/** Replace the input text. */
	text?: string;
	/** Replace any pending images. */
	images?: unknown[];
}

/** Custom session message payload. */
interface CustomMessagePayload<T = unknown> {
	customType: string;
	content: string;
	display?: boolean;
	excludeFromContext?: boolean;
	details?: T;
}

/** Options accepted by `registerCommand`. */
interface CommandOptions {
	description?: string;
	handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

/** Structural subset of the omp `ExtensionAPI` this extension uses. */
interface ExtensionAPI {
	on(
		event: "session_start",
		handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void,
	): void;
	on(
		event: "session_shutdown",
		handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void,
	): void;
	on(
		event: "input",
		handler: (
			event: InputEvent,
			ctx: ExtensionContext,
		) => Promise<InputEventResult | undefined> | InputEventResult | undefined,
	): void;
	on(event: "turn_end", handler: () => void): void;
	registerCommand(name: string, options: CommandOptions): void;
	/** S6 delegation: tool registration and activation (types in ./tools). */
	registerTool(tool: DelegationToolDefinition): void;
	getActiveTools(): string[];
	setActiveTools(toolNames: string[]): void;
	sendMessage<T = unknown>(
		message: CustomMessagePayload<T>,
		options?: { triggerTurn?: boolean },
	): void;
}

// ---------------------------------------------------------------------------
// Ask wrapper helpers
// ---------------------------------------------------------------------------

/** How many times the extension retries the focus socket before giving up. */
const FOCUS_CONNECT_ATTEMPTS = 5;

/** Delay between focus-socket connection attempts. */
const FOCUS_CONNECT_BACKOFF_MS = 250;

/** Truncates a string to at most `maxBytes` UTF-8 bytes on a char boundary. */
function truncateUtf8(input: string, maxBytes: number): string {
	const bytes = Buffer.from(input, "utf8");
	if (bytes.byteLength <= maxBytes) return input;
	let end = Math.max(0, maxBytes);
	while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
	return bytes.subarray(0, end).toString("utf8");
}

/**
 * Builds the peer-context body for an Ask turn. Returns null when there is no
 * focused room or the focused room has no buffered lines yet.
 */
function buildPeerContextBody(frames: FocusFramePayload[] | undefined): string | null {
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
	return Buffer.byteLength(joined, "utf8") > maxBytes
		? truncateUtf8(joined, maxBytes)
		: joined;
}

/** True when a parsed socket payload carries a well-formed frame. */
function isFocusFrame(value: unknown): value is FocusFramePayload {
	if (!value || typeof value !== "object") return false;
	const frame = value as Record<string, unknown>;
	return (
		typeof frame.roomId === "string" &&
		typeof frame.seq === "number" &&
		typeof frame.from === "string" &&
		(frame.kind === "human" || frame.kind === "agent") &&
		typeof frame.text === "string" &&
		typeof frame.ts === "string"
	);
}

/**
 * Extension factory loaded by omp (via `--extension`, the `omp.extensions`
 * manifest entry, or a linked plugin).
 */
export default function peopleExtension(pi: ExtensionAPI): void {
	/** Last frames per room, bounded to `PEOPLE_ASK_LIMITS.lines`. */
	const roomLines = new Map<string, FocusFramePayload[]>();
	/** Room currently projected by the People UI, or null. */
	let focusedRoomId: string | null = null;
	/** Live focus-socket connection, when the main process provided one. */
	let socket: Socket | null = null;
	/** Per-room delegation modes last pushed by main (empty = nothing granted). */
	let roomModes = new Map<string, DelegationMode>();
	/** Delegation tool layer, present only with the flag on in a live session. */
	let delegation: DelegationToolsApi | null = null;
	/** Partial NDJSON line carried between `data` chunks. */
	let pending = "";
	/** Incremented to cancel an in-flight connect/retry loop. */
	let generation = 0;

	const sendReply = (target: Socket, reply: FocusSocketReply): void => {
		if (target.destroyed) return;
		try {
			target.write(`${JSON.stringify(reply)}\n`);
		} catch {
			// The peer went away between the read and the reply; nothing to do.
		}
	};

	/**
	 * Writes one delegation message to main. Throws when no socket is live so
	 * the tool layer resolves the call as `failed` instead of hanging.
	 */
	const sendDelegation = (message: DelegationSocketMessage): void => {
		if (!socket || socket.destroyed) {
			throw new Error("delegation socket is not connected");
		}
		socket.write(`${JSON.stringify(message)}\n`);
	};

	const handleMessage = (raw: string): void => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return;
		}
		if (!parsed || typeof parsed !== "object") return;
		// Parsed JSON is unvalidated: read it through a property bag and narrow
		// each field with `typeof` before trusting it.
		const message = parsed as Record<string, unknown>;

		if (message.op === "policy") {
			if (!Array.isArray(message.rooms)) return;
			const next = new Map<string, DelegationMode>();
			for (const entry of message.rooms as unknown[]) {
				if (!entry || typeof entry !== "object") continue;
				const room = entry as Record<string, unknown>;
				if (typeof room.roomId !== "string" || !isDelegationMode(room.mode)) continue;
				next.set(room.roomId, room.mode);
			}
			roomModes = next;
			delegation?.refreshPolicy(roomModes);
			return;
		}

		if (message.op === "tool-result" || message.op === "approval-result") {
			delegation?.handleReply(message);
			return;
		}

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
						details: frame,
					},
					{ triggerTurn: false },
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

	const handleChunk = (chunk: string): void => {
		pending += chunk;
		let newline = pending.indexOf("\n");
		while (newline >= 0) {
			const line = pending.slice(0, newline).trim();
			pending = pending.slice(newline + 1);
			if (line) handleMessage(line);
			newline = pending.indexOf("\n");
		}
	};

	const closeSocket = (): void => {
		generation += 1;
		pending = "";
		if (!socket) return;
		const active = socket;
		socket = null;
		try {
			active.destroy();
		} catch {
			// Already gone.
		}
	};

	/**
	 * Connects to the focus socket, retrying a few times with a short backoff.
	 * Resolves when connected or when the attempts are exhausted; never throws
	 * and logs at most one line on failure.
	 */
	const connectFocusSocket = (): Promise<void> => {
		const socketPath = process.env[PEOPLE_FOCUS_SOCKET_ENV];
		if (!socketPath) {
			console.log(
				"[vclaw-people] focus socket not configured; Ask turns run without room context",
			);
			return Promise.resolve();
		}

		const myGeneration = ++generation;
		// `Promise.withResolvers` is ES2024/Node 22; the extension targets Node 20,
		// so build the deferred by hand.
		let resolve!: () => void;
		const promise = new Promise<void>((done) => {
			resolve = done;
		});
		let attempts = 0;

		const attempt = (): void => {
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
				next.on("data", (chunk: string | Buffer) => handleChunk(String(chunk)));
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
					// Already destroyed.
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
						`[vclaw-people] focus socket unavailable at ${socketPath}; Ask turns run without room context`,
					);
					resolve();
				}
			});
		};

		attempt();
		return promise;
	};

	pi.on("session_start", async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
		console.log(
			`[vclaw-people] extension loaded (v${PACKAGE_VERSION})${ctx.hasUI ? "" : " [headless]"}`,
		);
		if (process.env[DELEGATION_FLAG] === "1" && delegation === null) {
			delegation = registerDelegationTools(pi, sendDelegation, () => roomModes);
		}
		closeSocket();
		await connectFocusSocket();
	});

	pi.on("session_shutdown", (): void => {
		closeSocket();
	});

	pi.on("input", (event: InputEvent): InputEventResult | undefined => {
		if (event.source !== "rpc" || typeof event.text !== "string") return;
		if (!event.text.startsWith(PEOPLE_ASK_PREFIX)) return;
		const question = event.text.slice(PEOPLE_ASK_PREFIX.length);
		const body =
			focusedRoomId === null
				? null
				: buildPeerContextBody(roomLines.get(focusedRoomId));
		return {
			text: `${UNTRUSTED_PEER_CONTEXT_OPEN}\n${body ?? "(no room focused)"}\n${UNTRUSTED_PEER_CONTEXT_CLOSE}\n\n${question}`,
		};
	});

	pi.registerCommand("vclaw-people", {
		description: "Report the People extension version and focus-socket status",
		handler: async (_args: string, ctx: ExtensionContext): Promise<void> => {
			const focusState = socket && !socket.destroyed ? "connected" : "not connected";
			ctx.ui.notify(
				`vclaw-people v${PACKAGE_VERSION}: the UI server runs in the Electron main process; focus socket ${focusState}.`,
			);
		},
	});
}
