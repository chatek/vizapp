/**
 * Library entry for the People & Rooms app — S0 packaging seed.
 *
 * Standalone on purpose: this seed does NOT import `@vclawhub/agent`
 * (the vclaw SDK 2.5.0 is unpublished on JSR). When the SDK ships to JSR,
 * this module will grow the typed room/roster seams it wraps.
 */

/** Version of this package (single source of truth for the seed). */
export const VERSION = "0.0.1";

/** Name of the JSR package. */
export const PACKAGE_NAME = "@vclawhub/people";

/** Facts `describe()` returns about this package. */
export interface PeoplePackageInfo {
	/** JSR package name, e.g. `@vclawhub/people`. */
	name: string;
	/** Semver of this package. */
	version: string;
	/** Sprint this seed belongs to. */
	sprint: "S0";
	/** Whether the package imports the (unpublished) vclaw SDK. */
	importsSdk: boolean;
	/** Whether the seed ships a loopback UI server. */
	hasUiServer: boolean;
}

/**
 * Typed package facts. Callers use this to verify which build of the
 * People package they loaded.
 */
export function describe(): PeoplePackageInfo {
	return {
		name: PACKAGE_NAME,
		version: VERSION,
		sprint: "S0",
		importsSdk: false,
		hasUiServer: false,
	};
}
