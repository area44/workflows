import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { anySetupFailed, toError } from "@/autofix/errors";

describe("toError", () => {
  it("returns Error instances as-is", () => {
    const original = new Error("boom");
    expect(toError(original)).toBe(original);
  });

  it("wraps non-Error values in an Error", () => {
    const result = toError("plain string");
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe("plain string");
  });

  it("wraps numbers", () => {
    const result = toError(42);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe("42");
  });

  it("wraps null", () => {
    const result = toError(null);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe("null");
  });

  it("wraps undefined", () => {
    const result = toError(undefined);
    expect(result).toBeInstanceOf(Error);
    expect(result.message).toBe("undefined");
  });
});

describe("anySetupFailed", () => {
  const origEnv = process.env;

  beforeEach(() => {
    process.env = { ...origEnv };
  });

  afterEach(() => {
    process.env = origEnv;
  });

  it("returns false when no vars are set", () => {
    delete process.env.JS_SETUP_OUTCOME;
    delete process.env.NODE_SETUP_OUTCOME;
    expect(anySetupFailed(["JS_SETUP_OUTCOME", "NODE_SETUP_OUTCOME"])).toBe(false);
  });

  it("returns true when any var equals 'failure'", () => {
    process.env.JS_SETUP_OUTCOME = "failure";
    expect(anySetupFailed(["JS_SETUP_OUTCOME", "NODE_SETUP_OUTCOME"])).toBe(true);
  });

  it("returns true when a later var equals 'failure'", () => {
    process.env.NODE_SETUP_OUTCOME = "failure";
    expect(anySetupFailed(["JS_SETUP_OUTCOME", "NODE_SETUP_OUTCOME"])).toBe(true);
  });

  it("returns false when vars are set to other values", () => {
    process.env.JS_SETUP_OUTCOME = "success";
    process.env.NODE_SETUP_OUTCOME = "skipped";
    expect(anySetupFailed(["JS_SETUP_OUTCOME", "NODE_SETUP_OUTCOME"])).toBe(false);
  });

  it("returns false for an empty var list", () => {
    expect(anySetupFailed([])).toBe(false);
  });
});
