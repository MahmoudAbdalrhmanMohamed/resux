import { afterEach, describe, expect, it } from "vitest";
import { showError } from "resuxjs";
import { createPlainErrorBody } from "../src/server/runtime.ts";
import { resolveErrorStatusCode } from "../src/server-handler-error.js";

// The plain-text error body is what a non-HTML client gets. It had no test of its own: it must never put the message a
// server error was thrown with into a production response, and must keep it for a client error and for development.

const original = process.env.RESUX_DEBUG_ERRORS;
afterEach(() => {
  if (original === undefined) delete process.env.RESUX_DEBUG_ERRORS;
  else process.env.RESUX_DEBUG_ERRORS = original;
});

const serverError = { statusCode: 500, statusMessage: "Internal Server Error", message: "db password is hunter2", stack: "Error: db password is hunter2\n    at x" };

describe("createPlainErrorBody", () => {
  it("says Not found for a 404, in development too", () => {
    delete process.env.RESUX_DEBUG_ERRORS;
    expect(createPlainErrorBody({ statusCode: 404, statusMessage: "Not Found", message: "no such page /secret", stack: "s" }, false)).toBe("Not found");
    expect(createPlainErrorBody({ statusCode: 404, statusMessage: "Not Found", message: "m", stack: "s" }, true)).toBe("Not found");
  });

  it("shows only the reason phrase for a production server error", () => {
    delete process.env.RESUX_DEBUG_ERRORS;
    const body = createPlainErrorBody(serverError, false);
    expect(body).toBe("Internal Server Error");
    expect(body).not.toContain("hunter2");
  });

  it("withholds the text showError was given as a string", () => {
    delete process.env.RESUX_DEBUG_ERRORS;
    let thrown: unknown;
    try {
      showError("Maintenance until nine");
    } catch (error) {
      thrown = error;
    }
    const statusCode = resolveErrorStatusCode(thrown);
    expect(statusCode).toBe(500);
    const body = createPlainErrorBody(
      { statusCode, statusMessage: "Internal Server Error", message: (thrown as Error).message },
      false,
    );
    expect(body).toBe("Internal Server Error");
    expect(body).not.toContain("Maintenance until nine");
  });

  it("shows the stack in development", () => {
    expect(createPlainErrorBody(serverError, true)).toBe(serverError.stack);
  });

  it("shows the message with RESUX_DEBUG_ERRORS set, without a stack", () => {
    process.env.RESUX_DEBUG_ERRORS = "1";
    expect(createPlainErrorBody({ ...serverError, stack: undefined }, false)).toBe("db password is hunter2");
  });

  it("keeps the message of a client error in production", () => {
    delete process.env.RESUX_DEBUG_ERRORS;
    expect(createPlainErrorBody({ statusCode: 400, statusMessage: "Bad Request", message: "name is required" }, false)).toBe("name is required");
  });
});
