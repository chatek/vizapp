import { describe, expect, it } from "vitest";

import {
  A2UI_CATALOG_ID,
  isA2uiEnabled,
  validateA2uiBatch,
  validateA2uiMessage,
} from "../../electron/main/a2ui";

const ENV_KEY = "VIZMASTER_A2UI";

function validCreate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: "1.0",
    surfaceId: "surface-1",
    createSurface: { title: "Hello" },
    sendDataModel: false,
    ...overrides,
  };
}

describe("isA2uiEnabled", () => {
  it("defaults off", () => {
    delete process.env[ENV_KEY];
    expect(isA2uiEnabled()).toBe(false);
  });

  it("is off for values other than exactly 1", () => {
    for (const v of ["0", "true", "yes", "1 ", " 1", "01"]) {
      process.env[ENV_KEY] = v;
      expect(isA2uiEnabled()).toBe(false);
    }
  });

  it("turns on only with the exact value 1", () => {
    process.env[ENV_KEY] = "1";
    expect(isA2uiEnabled()).toBe(true);
    delete process.env[ENV_KEY];
  });
});

describe("validateA2uiMessage", () => {
  it("accepts a valid createSurface", () => {
    expect(validateA2uiMessage(validCreate())).toEqual({ ok: true });
  });

  it("accepts other known kinds with a surface id", () => {
    expect(
      validateA2uiMessage({ version: "1.0", surfaceId: "s", updateComponents: [{ id: "root", component: "Column", children: [] }] }),
    ).toEqual({ ok: true });
    expect(
      validateA2uiMessage({ version: "1.0", surfaceId: "s", updateDataModel: {} }),
    ).toEqual({ ok: true });
    expect(
      validateA2uiMessage({ version: "1.0", surfaceId: "s", deleteSurface: {} }),
    ).toEqual({ ok: true });
  });

  it("rejects missing or invalid version", () => {
    const { version: _v, ...missing } = validCreate();
    expect(validateA2uiMessage(missing).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ version: "2.0" })).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ version: 1 })).ok).toBe(false);
  });

  it("rejects a wrong or malformed catalog id", () => {
    expect(
      validateA2uiMessage(validCreate({ catalogId: "https://evil.example/catalog" })).ok,
    ).toBe(false);
    expect(validateA2uiMessage(validCreate({ catalogId: "ftp://x/y" })).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ catalogId: "not-a-url" })).ok).toBe(false);
    expect(
      validateA2uiMessage(validCreate({ catalogId: A2UI_CATALOG_ID })).ok,
    ).toBe(true);
  });

  it("rejects sendDataModel true on createSurface", () => {
    expect(validateA2uiMessage(validCreate({ sendDataModel: true })).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ sendDataModel: undefined })).ok).toBe(false);
  });

  it("rejects unknown kinds and multiple kind keys", () => {
    expect(
      validateA2uiMessage({ version: "1.0", surfaceId: "s", destroySurface: {} }).ok,
    ).toBe(false);
    expect(validateA2uiMessage({ version: "1.0", surfaceId: "s" }).ok).toBe(false);
    expect(
      validateA2uiMessage({
        version: "1.0",
        surfaceId: "s",
        createSurface: {},
        deleteSurface: {},
      }).ok,
    ).toBe(false);
  });

  it("rejects invalid surface ids for every kind", () => {
    const { surfaceId: _s, ...missing } = validCreate();
    expect(validateA2uiMessage(missing).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ surfaceId: "" })).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ surfaceId: 42 })).ok).toBe(false);
    expect(
      validateA2uiMessage({ version: "1.0", surfaceId: "", deleteSurface: {} }).ok,
    ).toBe(false);
  });

  it("validates inline components and dataModel shapes on createSurface", () => {
    expect(validateA2uiMessage(validCreate({ components: [] })).ok).toBe(true);
    expect(validateA2uiMessage(validCreate({ components: "nope" })).ok).toBe(false);
    expect(validateA2uiMessage(validCreate({ dataModel: {} })).ok).toBe(true);
    expect(validateA2uiMessage(validCreate({ dataModel: [1] })).ok).toBe(false);
  });

  it("rejects non-object messages", () => {
    expect(validateA2uiMessage(null).ok).toBe(false);
    expect(validateA2uiMessage("nope").ok).toBe(false);
    expect(validateA2uiMessage([]).ok).toBe(false);
  });
});

describe("validateA2uiBatch", () => {
  it("groups valid messages by surface", () => {
    const a = validCreate({ surfaceId: "a" });
    const b = { version: "1.0", surfaceId: "b", deleteSurface: {} };
    const result = validateA2uiBatch([a, b]);
    expect(result.surfaces).toEqual([
      { surfaceId: "a", messages: [a] },
      { surfaceId: "b", messages: [b] },
    ]);
    expect(result.rejected).toEqual([]);
  });

  it("drops the whole surface when one message is invalid, preserving a different valid surface", () => {
    const good = validCreate({ surfaceId: "good" });
    const bad1 = { version: "1.0", surfaceId: "bad", updateComponents: [] };
    const bad2 = { version: "1.0", surfaceId: "bad", updateComponents: "oops" };
    const result = validateA2uiBatch([good, bad1, bad2]);

    expect(result.surfaces).toEqual([{ surfaceId: "good", messages: [good] }]);
    expect(result.rejected).toHaveLength(2);
    expect(result.rejected[0]).toMatchObject({ surfaceId: "bad" });
    expect(result.rejected[0].value).toEqual(bad1);
  });

  it("reports unknown-kind rejections as surfaceId null without poisoning a valid surface", () => {
    const good = validCreate({ surfaceId: "good" });
    const unknown = { version: "1.0", surfaceId: "good", destroySurface: {} };
    const result = validateA2uiBatch([good, unknown]);

    expect(result.surfaces).toEqual([{ surfaceId: "good", messages: [good] }]);
    expect(result.rejected).toEqual([
      { surfaceId: null, reason: expect.any(String), value: unknown },
    ]);
  });

  it("reports missing-surface rejections as surfaceId null", () => {
    const { surfaceId: _s, ...noSurface } = validCreate();
    const result = validateA2uiBatch([noSurface]);
    expect(result.surfaces).toEqual([]);
    expect(result.rejected[0].surfaceId).toBeNull();
  });

  it("returns empty surfaces for an empty batch", () => {
    expect(validateA2uiBatch([])).toEqual({ surfaces: [], rejected: [] });
  });
});
