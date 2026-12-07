import { describe, expect, it } from "vitest";
import { createError, showError } from "resuxjs";
import { resolveErrorStatusCode, resolveErrorStatusMessage } from "../src/server-handler-error.js";

// Regression: a page that threw createError({ statusCode: 404 }) answered HTTP 500 with the status text
// "Internal Server Error". The render catch-all passed a hardcoded 500 to the error document and mapped
// every status except 404 to "Internal Server Error", so a not-found page was served as a server error
// and a 403 looked like a crash. guide/app-shell-errors.md documents error.vue rendering not-found and
// server errors, and reference/composables.md documents createError/showError carrying a statusCode.

describe("the status a thrown error asks for", () => {
  it("keeps the statusCode of a created error", () => {
    expect(resolveErrorStatusCode(createError({ statusCode: 404, message: "Product not found" }))).toBe(404);
    expect(resolveErrorStatusCode(createError({ statusCode: 403, message: "Access denied", fatal: true }))).toBe(403);
    expect(resolveErrorStatusCode(createError({ statusCode: 503, message: "Down" }))).toBe(503);
  });

  it("keeps the statusCode showError throws", () => {
    try {
      showError({ statusCode: 403, message: "Access denied" });
    } catch (error) {
      expect(resolveErrorStatusCode(error)).toBe(403);
    }
  });

  it("falls back to 500 for an ordinary error or a status outside the HTTP error range", () => {
    expect(resolveErrorStatusCode(new Error("boom"))).toBe(500);
    expect(resolveErrorStatusCode("boom")).toBe(500);
    expect(resolveErrorStatusCode(undefined)).toBe(500);
    expect(resolveErrorStatusCode(createError({ statusCode: 200, message: "not an error" }))).toBe(500);
    expect(resolveErrorStatusCode(createError({ statusCode: 700, message: "nonsense" }))).toBe(500);
  });
});

describe("the status text of the error page", () => {
  it("names the status instead of calling everything an internal error", () => {
    expect(resolveErrorStatusMessage(404)).toBe("Not Found");
    expect(resolveErrorStatusMessage(403)).toBe("Forbidden");
    expect(resolveErrorStatusMessage(401)).toBe("Unauthorized");
    expect(resolveErrorStatusMessage(500)).toBe("Internal Server Error");
  });

  it("still has a phrase for a status it does not know", () => {
    expect(resolveErrorStatusMessage(418)).toBe("Request Error");
    expect(resolveErrorStatusMessage(599)).toBe("Internal Server Error");
  });
});
