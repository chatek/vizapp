import { test, expect, type TestInfo } from "@playwright/test";
import { chromium, type Browser, type Page } from "playwright";
import { spawn, type ChildProcess } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	FuseState,
	FuseV1Options,
	getCurrentFuseWire,
	type FuseConfig,
} from "@electron/fuses";

import {
	MAX_PACKAGED_SMOKE_MARKER_BYTES,
	PACKAGED_RENDERER_URL,
	PACKAGED_SMOKE_FLAG,
	PACKAGED_SMOKE_READY_EVENT,
} from "../../electron/main/packaged-smoke";

// THE goal's closing test (packaging doc §17/§21).
//
// A hardened release build has after-pack Electron fuses (RunAsNode/NodeCliInspect
// off, ASAR integrity on). Playwright's Electron launcher cannot attach to that
// build, and CDP-driving the full UI is not a supported release path. The release
// gate for a hardened package is the app's own documented `--packaged-smoke`
// readiness check: start the real executable, require exit 0, and assert the
// readiness marker event/URL/version. Never weaken the fuses or re-enable
// RunAsNode for a test.
//
// The full clean-home → prompt → vizshow goal is opt-in (VCLAW_E2E_FULL_GOAL=1)
// and is driven over CDP (`--remote-debugging-port`) so it works against the same
// hardened package without weakening fuses. A clean home needs model provider keys
// seeded (see seedCleanHome) or the UI reports "No model available" and cannot
// start the turn; that no-model window close is a known pre-existing robustness
// defect (reproduced on 1.1.24), not a reason to skip silently.

// REQUIREMENT: VCLAW_E2E_APP must point at a REAL packaged VizMaster.app bundle
// or the executable inside it. There is deliberately no fallback path: a stale
// default silently turned the release test into a skip.
const APP_INPUT = process.env.VCLAW_E2E_APP;
const APP = resolvePackagedExecutable(APP_INPUT);
const FULL_GOAL = process.env.VCLAW_E2E_FULL_GOAL === "1";
const AUTH_SOURCE = join(homedir(), ".pi", "agent", "auth.json");
const PROVIDER_KEYS_SOURCE = join(
	homedir(),
	".vizmaster",
	"config",
	"provider-keys",
);
const APP_REQUIREMENT =
	"packaged-goal.spec.ts requires VCLAW_E2E_APP to point at a real packaged VizMaster.app bundle or its executable";

/**
 * A clean home needs the same provider state a real first-run user supplies: the
 * OMP auth file AND the provider-key files the seeded `models.yml` references
 * (`apiKey: "!cat <home>/.vizmaster/config/provider-keys/<provider>.key"`).
 * Without the keys the catalog reports every model `available: false`, the UI
 * shows "No model available", and a prompt cannot start a turn.
 */
function seedCleanHome(home: string): void {
	mkdirSync(join(home, ".pi", "agent"), { recursive: true });
	writeFileSync(
		join(home, ".pi", "agent", "auth.json"),
		readFileSync(AUTH_SOURCE),
	);
	if (!existsSync(PROVIDER_KEYS_SOURCE)) {
		throw new Error(
			`full goal needs provider keys at ${PROVIDER_KEYS_SOURCE}: the seeded models.yml references provider-keys/*.key`,
		);
	}
	const destination = join(home, ".vizmaster", "config", "provider-keys");
	mkdirSync(destination, { recursive: true });
	let copied = 0;
	for (const name of readdirSync(PROVIDER_KEYS_SOURCE)) {
		if (!name.endsWith(".key")) continue;
		cpSync(join(PROVIDER_KEYS_SOURCE, name), join(destination, name));
		copied += 1;
	}
	if (copied === 0)
		throw new Error(
			`full goal needs at least one .key file under ${PROVIDER_KEYS_SOURCE}`,
		);
}

const SMOKE_TIMEOUT_MS = 45_000;
const DIAGNOSTICS_LIMIT = 64 * 1024;

function readPackageVersion(): string {
	const parsed: unknown = JSON.parse(
		readFileSync(
			fileURLToPath(new URL("../../package.json", import.meta.url)),
			"utf8",
		),
	);
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		!("version" in parsed) ||
		typeof parsed.version !== "string" ||
		parsed.version === ""
	) {
		throw new Error("package.json is missing its version");
	}
	return parsed.version;
}

const PACKAGE_VERSION = readPackageVersion();

function resolvePackagedExecutable(
	input: string | undefined,
): string | undefined {
	if (input === undefined) return undefined;
	try {
		return statSync(input).isDirectory()
			? join(input, "Contents", "MacOS", "VizMaster")
			: input;
	} catch {
		return input;
	}
}

function outputTail(output: string): string {
	return output.length > DIAGNOSTICS_LIMIT
		? `…\n${output.slice(-DIAGNOSTICS_LIMIT)}`
		: output;
}

function killProcessTree(child: ChildProcess): void {
	if (child.pid === undefined) return;
	try {
		if (process.platform === "win32") {
			spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], {
				stdio: "ignore",
			});
		} else {
			process.kill(-child.pid, "SIGKILL");
		}
	} catch {
		child.kill("SIGKILL");
	}
}

/**
 * Classify the supplied package from its own Electron fuse wire. A hardened
 * package must use the smoke gate; a fuse-read failure is a blocker, not a
 * reason to fall through to an unsupported UI drive.
 */
async function isHardenedProductionPackage(
	executable: string,
): Promise<boolean> {
	let wire: FuseConfig<FuseState>;
	try {
		wire = await getCurrentFuseWire(executable);
	} catch (error) {
		throw new Error(
			`could not read Electron fuses from ${executable}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	return (
		wire[FuseV1Options.RunAsNode] === FuseState.DISABLE &&
		wire[FuseV1Options.EnableNodeCliInspectArguments] === FuseState.DISABLE &&
		wire[FuseV1Options.OnlyLoadAppFromAsar] === FuseState.ENABLE
	);
}

interface PackagedSmokeRun {
	code: number | null;
	signal: NodeJS.Signals | null;
	timedOut: boolean;
	output: string;
	markerPath: string;
}

function spawnPackagedSmoke(
	executable: string,
	workspace: string,
): Promise<PackagedSmokeRun> {
	const home = join(workspace, "home");
	const markerPath = join(workspace, "ready.json");
	mkdirSync(home, { recursive: true });
	let child: ChildProcess;
	try {
		child = spawn(
			executable,
			[
				`${PACKAGED_SMOKE_FLAG}${markerPath}`,
				`--user-data-dir=${join(workspace, "user-data")}`,
			],
			{
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					...process.env,
					HOME: home,
					USERPROFILE: home,
					XDG_CONFIG_HOME: join(home, ".config"),
					ELECTRON_ENABLE_LOGGING: "1",
				} as Record<string, string>,
			},
		);
	} catch (error) {
		return Promise.reject(error);
	}

	let output = "";
	const collect = (chunk: Buffer | string): void => {
		output = (output + chunk.toString()).slice(-DIAGNOSTICS_LIMIT);
	};
	child.stdout?.on("data", collect);
	child.stderr?.on("data", collect);

	// ES2022 lib has no Promise.withResolvers; the executor form is required.
	return new Promise<PackagedSmokeRun>((resolve, reject) => {
		let timedOut = false;
		let settled = false;
		const finish = (
			code: number | null,
			signal: NodeJS.Signals | null,
		): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve({ code, signal, timedOut, output, markerPath });
		};
		const timer = setTimeout(() => {
			timedOut = true;
			killProcessTree(child);
		}, SMOKE_TIMEOUT_MS);
		child.on("error", (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", finish);
	});
}

/**
 * Run the documented readiness gate: `--packaged-smoke=<absolute marker>` with
 * an isolated home/user-data directory, then require exit 0 and a bounded,
 * parseable marker. The marker itself is asserted by the test.
 */
async function runPackagedSmoke(
	executable: string,
): Promise<{ event?: unknown; url?: unknown; version?: unknown }> {
	const workspace = mkdtempSync(join(tmpdir(), "vclaw-packaged-smoke-"));
	let diagnostics = "";
	try {
		const run = await spawnPackagedSmoke(executable, workspace);
		diagnostics = run.output;
		if (run.timedOut)
			throw new Error(
				`packaged app did not report readiness within ${SMOKE_TIMEOUT_MS}ms`,
			);
		if (run.code !== 0 || run.signal !== null) {
			throw new Error(
				`packaged app exited with code ${run.code ?? "null"} (signal ${run.signal ?? "none"})`,
			);
		}
		if (!existsSync(run.markerPath))
			throw new Error("packaged app exited without writing a readiness marker");
		const raw = readFileSync(run.markerPath, "utf8");
		if (Buffer.byteLength(raw, "utf8") > MAX_PACKAGED_SMOKE_MARKER_BYTES) {
			throw new Error(
				`readiness marker exceeds ${MAX_PACKAGED_SMOKE_MARKER_BYTES} bytes`,
			);
		}
		let marker: unknown;
		try {
			marker = JSON.parse(raw);
		} catch {
			throw new Error("readiness marker is not valid JSON");
		}
		if (typeof marker !== "object" || marker === null)
			throw new Error("readiness marker is not an object");
		if (!("event" in marker) || !("url" in marker) || !("version" in marker)) {
			throw new Error("readiness marker is missing event/url/version");
		}
		return { event: marker.event, url: marker.url, version: marker.version };
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(
			`${detail}\n--- packaged app output ---\n${outputTail(diagnostics)}`,
		);
	} finally {
		rmSync(workspace, { recursive: true, force: true });
	}
}

/**
 * Full clean-home goal for a non-hardened e2e build: one prompt, then the
 * vizshow artefact (BUILD.json status done + standalone render) must appear.
 */
/**
 * Copying key files is not enough: every model reports `available:false` until
 * the provider is saved through the app (measured 0 -> 4 for zai via
 * `providers.saveApiKey`). Install the seeded keys through the preload bridge,
 * then select a model from one of those providers: the app's automatic fallback
 * can pick a model whose provider has no credential in a clean home (measured:
 * anthropic/claude-fable-5 -> "No credential", the turn never builds).
 */
async function installProviderKeys(page: Page, home: string): Promise<string> {
	const destination = join(home, ".vizmaster", "config", "provider-keys");
	const providerKeys: { provider: string; key: string }[] = [];
	for (const name of readdirSync(destination)) {
		if (!name.endsWith(".key")) continue;
		providerKeys.push({
			provider: name.slice(0, -4),
			key: readFileSync(join(destination, name), "utf8").trim(),
		});
	}
	if (providerKeys.length === 0)
		throw new Error("full goal needs at least one seeded provider key");
	await page.evaluate(async (entries: { provider: string; key: string }[]) => {
		const prime = (
			window as unknown as {
				prime?: {
					providers?: {
						saveApiKey(provider: string, key: string): Promise<unknown>;
						catalog(force?: boolean): Promise<unknown>;
					};
				};
			}
		).prime;
		if (!prime?.providers)
			throw new Error("preload provider bridge is unavailable");
		for (const entry of entries)
			await prime.providers.saveApiKey(entry.provider, entry.key);
		await prime.providers.catalog(true);
	}, providerKeys);

	const installed = providerKeys.map((entry) => entry.provider);
	const target = await page.evaluate(async (providers: string[]) => {
		const prime = (
			window as unknown as {
				prime?: {
					providers?: {
						catalog(force?: boolean): Promise<{
							models?: {
								key?: string;
								name?: string;
								provider?: string;
								available?: boolean;
							}[];
						}>;
					};
				};
			}
		).prime;
		const catalog = await prime?.providers?.catalog(true);
		const usable = (catalog?.models ?? []).find(
			(model) =>
				model.available === true &&
				typeof model.provider === "string" &&
				providers.includes(model.provider),
		);
		return usable ? { key: usable.key ?? "", name: usable.name ?? "" } : null;
	}, installed);

	const picker = page.locator('button[aria-label^="Model:"]').first();
	if (target !== null) {
		await picker.click().catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 500));
		const option = page
			.locator(".model-picker__option")
			.filter({ hasText: target.name === "" ? target.key : target.name })
			.first();
		if ((await option.count().catch(() => 0)) > 0)
			await option.click().catch(() => {});
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	for (let attempt = 0; attempt < 30; attempt += 1) {
		const label = await picker.getAttribute("aria-label").catch(() => null);
		if (label !== null && !label.includes("No model available")) return label;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(
		"provider keys were installed through the app but no model could be selected",
	);
}

async function waitForCdp(
	port: number,
	child: ChildProcess,
	outputRef: { text: string },
): Promise<string> {
	const deadline = Date.now() + 60_000;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(
				`packaged app exited before CDP was ready (code ${child.exitCode})\n--- packaged app output ---\n${outputTail(outputRef.text)}`,
			);
		}
		try {
			const response = await fetch(`http://127.0.0.1:${port}/json/version`);
			if (response.ok) return `http://127.0.0.1:${port}`;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error(
		`CDP did not become ready on port ${port}\n--- packaged app output ---\n${outputTail(outputRef.text)}`,
	);
}

async function waitForGoalPage(browser: Browser) {
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		const page = browser
			.contexts()[0]
			?.pages()
			.find((candidate) => candidate.url().startsWith("prime-work://app"));
		if (page) return page;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	throw new Error("packaged app did not expose prime-work://app over CDP");
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
	if (child.exitCode !== null) return Promise.resolve();
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			resolve();
		}, timeoutMs);
		child.once("close", () => {
			clearTimeout(timer);
			resolve();
		});
	});
}

/**
 * Full clean-home goal driven over CDP against the packaged executable itself.
 * CDP is used instead of Playwright's Electron launcher so the SAME hardened
 * release package can be exercised without weakening any fuse.
 */
async function runCleanHomeGoal(
	executable: string,
	testInfo: TestInfo,
): Promise<void> {
	const home = `/tmp/vclaw-e2e-goal-${Date.now()}`;
	seedCleanHome(home);
	const port = 9620 + Math.floor(Math.random() * 200);
	const outputRef = { text: "" };
	let child: ChildProcess | undefined;
	let browser: Browser | undefined;
	try {
		child = spawn(
			executable,
			[
				`--remote-debugging-port=${port}`,
				`--user-data-dir=${join(home, "Library", "Application Support", "vclaw")}`,
			],
			{
				detached: process.platform !== "win32",
				stdio: ["ignore", "pipe", "pipe"],
				env: {
					...process.env,
					HOME: home,
					USERPROFILE: home,
					XDG_CONFIG_HOME: join(home, ".config"),
				} as Record<string, string>,
			},
		);
		const collect = (chunk: Buffer | string): void => {
			outputRef.text = (outputRef.text + chunk.toString()).slice(
				-DIAGNOSTICS_LIMIT,
			);
		};
		child.stdout?.on("data", collect);
		child.stderr?.on("data", collect);

		const cdpUrl = await waitForCdp(port, child, outputRef);
		browser = await chromium.connectOverCDP(cdpUrl);
		const page = await waitForGoalPage(browser);

		// The seeded default project must exist before any prompt. Seeding is
		// asynchronous (~3s measured); CDP readiness can win that race.
		const seeded = join(home, ".vizmaster", "default");
		await expect
			.poll(() => existsSync(join(seeded, "BUILD.json")), { timeout: 60_000 })
			.toBe(true);
		await expect
			.poll(
				() => existsSync(join(seeded, ".omp", "tools", "build-vizshow.ts")),
				{ timeout: 60_000 },
			)
			.toBe(true);

		await page
			.locator(".app-shell")
			.waitFor({ state: "visible", timeout: 60_000 });

		const selectedModel = await installProviderKeys(page, home);
		console.log(`E2E: model selected: ${selectedModel}`);

		// A prompt: the composer. The assistant should run buildVizShow for a chart request.
		const composer = page.locator('textarea, [contenteditable="true"]').first();
		await composer.waitFor({ state: "visible", timeout: 60_000 });
		await composer.fill(
			"Build me a VizShow: a bar chart of quarterly revenue for 2026, Q1 120k Q2 135k Q3 150k Q4 180k.",
		);
		await composer.press("Enter");

		const deadline = Date.now() + 8 * 60 * 1000;
		let buildDir = "";
		while (Date.now() < deadline) {
			const root = join(home, ".vizmaster", "vizshow");
			if (existsSync(root)) {
				const done = readdirSync(root).find((name) => {
					try {
						const manifest = JSON.parse(
							readFileSync(join(root, name, "BUILD.json"), "utf8"),
						);
						return manifest.status === "done";
					} catch {
						return false;
					}
				});
				if (done) {
					buildDir = join(root, done);
					break;
				}
			}
			await new Promise((resolve) => setTimeout(resolve, 5_000));
		}
		if (buildDir === "") {
			throw new Error(
				`a done vizshow build directory did not appear from one prompt\n--- packaged app output ---\n${outputTail(outputRef.text)}`,
			);
		}
		const manifest = JSON.parse(
			readFileSync(join(buildDir, "BUILD.json"), "utf8"),
		);
		expect(manifest.status).toBe("done");
		expect(
			existsSync(join(buildDir, manifest.entry ?? "index.html")),
			"standalone render present",
		).toBe(true);
		console.log(`E2E: build ${manifest.id} at ${buildDir}`);
	} finally {
		await browser?.close().catch(() => {});
		if (child !== undefined) {
			killProcessTree(child);
			await waitForExit(child, 15_000);
		}
		// Keep the home for post-run inspection on failure; clean on success.
		if (testInfo.status === "passed")
			rmSync(home, { recursive: true, force: true });
		else console.log(`E2E: home kept at ${home}`);
	}
}

// biome-ignore lint/correctness/noEmptyPattern: Playwright requires the test callback's first argument to be a destructuring pattern
test("packaged app release gate (hardened smoke or non-hardened clean-home goal)", async ({}, testInfo) => {
	testInfo.setTimeout(15 * 60 * 1000);
	if (APP_INPUT === undefined) {
		test.skip(true, `${APP_REQUIREMENT}; it is currently unset.`);
		return;
	}
	if (APP === undefined || !existsSync(APP)) {
		throw new Error(
			`${APP_REQUIREMENT}; ${APP ?? APP_INPUT} does not exist (build or point at the packaged app first).`,
		);
	}

	const hardened = await isHardenedProductionPackage(APP);
	console.log(`E2E: packaged app hardened=${hardened}`);
	// Default release gate: the app's own documented readiness smoke, for hardened
	// and non-hardened packages alike. The full goal is opt-in and CDP-driven.
	if (!FULL_GOAL) {
		const marker = await runPackagedSmoke(APP);
		expect(marker.event, "readiness marker event").toBe(
			PACKAGED_SMOKE_READY_EVENT,
		);
		expect(marker.url, "readiness marker renderer URL").toBe(
			PACKAGED_RENDERER_URL,
		);
		expect(marker.version, "readiness marker app version").toBe(
			PACKAGE_VERSION,
		);
		console.log(
			`E2E: ${PACKAGED_SMOKE_READY_EVENT} ${String(marker.url)} (version ${String(marker.version)})`,
		);
		return;
	}

	await runCleanHomeGoal(APP, testInfo);
});
