import { describe, expect, it } from "vite-plus/test";

import { isObject } from "@/utils/object";

describe("isObject", () => {
  it("returns true for a plain object", () => {
    expect(isObject({})).toBe(true);
  });

  it("returns true for an object with fields", () => {
    expect(isObject({ name: "demo", version: "1.0.0" })).toBe(true);
  });

  it("returns true for a Date instance", () => {
    expect(isObject(new Date())).toBe(true);
  });

  it("returns false for null", () => {
    expect(isObject(null)).toBe(false);
  });

  it("returns false for an array", () => {
    expect(isObject([])).toBe(false);
  });

  it("returns false for a string", () => {
    expect(isObject("hello")).toBe(false);
  });

  it("returns false for a number", () => {
    expect(isObject(42)).toBe(false);
  });

  it("returns false for a boolean", () => {
    expect(isObject(true)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(isObject(undefined)).toBe(false);
  });
});
