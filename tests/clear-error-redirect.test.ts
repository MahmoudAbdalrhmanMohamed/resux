import { describe, expect, it } from "vitest";
import { clearError, showError, useError } from "../src/runtime/index.js";

describe("clearError", () => {
  it("clears the active error with no argument", () => {
    expect(() => showError({ statusCode: 500, message: "boom" })).toThrow();
    expect(useError().value).not.toBeNull();
    clearError();
    expect(useError().value).toBeNull();
  });

  it("accepts a redirect path and still clears the error", () => {
    expect(() => showError({ statusCode: 500, message: "boom" })).toThrow();
    clearError("/recover");
    expect(useError().value).toBeNull();
  });

  it("accepts an object with a redirect path and still clears the error", () => {
    expect(() => showError({ statusCode: 500, message: "boom" })).toThrow();
    clearError({ redirect: "/recover" });
    expect(useError().value).toBeNull();
  });

  it("ignores a redirect on the server, where there is nothing to navigate", () => {
    expect(() => showError({ statusCode: 404, message: "missing" })).toThrow();
    expect(() => clearError("/recover")).not.toThrow();
    expect(useError().value).toBeNull();
  });
});
