import { describe, expect, it } from "vitest";

import {
  KARD_FLAGS_DEFAULT,
  parseBoolFlag,
  readKardFlags,
} from "./flags";

describe("parseBoolFlag", () => {
  it("accepts common truthy spellings (case-insensitive)", () => {
    for (const s of ["1", "true", "TRUE", "Yes", "yes", "on", "ON"]) {
      expect(parseBoolFlag(s, false)).toBe(true);
    }
  });

  it("accepts common falsy spellings", () => {
    for (const s of ["0", "false", "FALSE", "No", "no", "off", "OFF"]) {
      expect(parseBoolFlag(s, true)).toBe(false);
    }
  });

  it("returns fallback for undefined / empty / unrecognised", () => {
    expect(parseBoolFlag(undefined, true)).toBe(true);
    expect(parseBoolFlag(undefined, false)).toBe(false);
    expect(parseBoolFlag("", true)).toBe(true);
    expect(parseBoolFlag("   ", false)).toBe(false);
    expect(parseBoolFlag("maybe", true)).toBe(true);
    expect(parseBoolFlag("maybe", false)).toBe(false);
  });

  it("trims surrounding whitespace", () => {
    expect(parseBoolFlag("  1  ", false)).toBe(true);
    expect(parseBoolFlag("\ton\n", false)).toBe(true);
  });
});

describe("readKardFlags", () => {
  it("defaults every flag to true when env is empty", () => {
    expect(readKardFlags({})).toEqual(KARD_FLAGS_DEFAULT);
    expect(readKardFlags({}).enable_lora).toBe(true);
    expect(readKardFlags({}).enable_freeinit).toBe(true);
    expect(readKardFlags({}).enable_masked_cfg).toBe(true);
    expect(readKardFlags({}).enable_targeted_resample).toBe(true);
  });

  it("flips individual flags off when their env var is falsy", () => {
    const flags = readKardFlags({
      ENABLE_LORA: "0",
      ENABLE_FREEINIT: "false",
      ENABLE_MASKED_CFG: "no",
      ENABLE_TARGETED_RESAMPLE: "off",
    });
    expect(flags).toEqual({
      enable_lora: false,
      enable_freeinit: false,
      enable_masked_cfg: false,
      enable_targeted_resample: false,
    });
  });

  it("flips only the flags that are set; others stay on", () => {
    const flags = readKardFlags({ ENABLE_FREEINIT: "0" });
    expect(flags.enable_freeinit).toBe(false);
    expect(flags.enable_lora).toBe(true);
    expect(flags.enable_masked_cfg).toBe(true);
    expect(flags.enable_targeted_resample).toBe(true);
  });

  it("unrecognised values fall back to defaults (do not silently flip)", () => {
    const flags = readKardFlags({
      ENABLE_LORA: "maybe",
      ENABLE_FREEINIT: "kinda",
    });
    expect(flags.enable_lora).toBe(true);
    expect(flags.enable_freeinit).toBe(true);
  });
});
