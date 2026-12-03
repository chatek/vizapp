/**
 * omp extension entry for the People & Rooms app — S0 packaging seed.
 *
 * Standalone on purpose: this file imports nothing. The vclaw SDK
 * (`@vclawhub/agent` 2.5.0) is unpublished on JSR, so a JSR-published
 * package cannot import it yet; the seam types below mirror only the
 * omp extension API surface this seed touches. When the SDK ships, this
 * entry grows the real roster/rooms/scheduler ownership (sprints S1+).
 */

/** Version of this package; mirrors src/index.ts. */
const PACKAGE_VERSION = "0.0.1";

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

/** Options accepted by `registerCommand`. */
interface CommandOptions {
	description?: string;
	handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
}

/** Structural subset of the omp `ExtensionAPI` this seed uses. */
interface ExtensionAPI {
	on(
		event: "session_start",
		handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void,
	): void;
	registerCommand(name: string, options: CommandOptions): void;
}

/**
 * Extension factory loaded by omp (via `--extension`, the `pi.extensions`
 * manifest entry, or a linked plugin).
 */
export default function peopleExtension(pi: ExtensionAPI): void {
	pi.on("session_start", async (_event: unknown, ctx: ExtensionContext): Promise<void> => {
		console.log(
			`[vclaw-people] extension loaded (v${PACKAGE_VERSION})${ctx.hasUI ? "" : " [headless]"}`,
		);
	});

	pi.registerCommand("vclaw-people", {
		description: "Report the People package version and loopback UI server status",
		handler: async (_args: string, ctx: ExtensionContext): Promise<void> => {
			ctx.ui.notify(
				`vclaw-people v${PACKAGE_VERSION}: no loopback UI server is configured in this seed — the UI server ships in S2. This command reports status only.`,
			);
		},
	});
}
