/**
 * Library entry for the People & Rooms app.
 *
 * Standalone on purpose: this package does NOT import `@vclawhub/agent`.
 * The app's ARC client + loopback server live in the VizApp Electron main
 * process (the single mesh holder); this package ships the omp extension
 * (focus socket client, Ask wrapper, scoped delegation tools) and the
 * prebuilt pane bundle. Adopting the JSR-published SDK (3.0.5) is a pin
 * decision, not an availability one.
 */

/** Version of this package (single source of truth). */
export const VERSION = "0.1.0";

/** Name of the JSR package. */
export const PACKAGE_NAME = "@vclawhub/people";

/** Facts `describe()` returns about this package. */
export interface PeoplePackageInfo {
	/** JSR package name, e.g. `@vclawhub/people`. */
	name: string;
	/** Semver of this package. */
	version: string;
	/** Sprint range this package implements (S0–S6 landed in the app tree). */
	sprints: string;
	/** Whether the package imports `@vclawhub/agent` (it deliberately does not). */
	importsSdk: boolean;
	/** Whether the package starts a loopback UI server (it does not; Electron main does). */
	hasUiServer: boolean;
	/** Whether the package ships the prebuilt People & Rooms pane bundle. */
	shipsUiBundle: boolean;
}

/**
 * Typed package facts. Callers use this to verify which build of the
 * People package they loaded.
 */
export function describe(): PeoplePackageInfo {
	return {
		name: PACKAGE_NAME,
		version: VERSION,
		sprints: "S0-S6",
		importsSdk: false,
		hasUiServer: false,
		shipsUiBundle: true,
	};
}
