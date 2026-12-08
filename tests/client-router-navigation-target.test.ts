import { describe, expect, it } from "vitest";
import { clientRuntimePart05 } from "../src/runtime/client-source/part-05.js";

// The client router ships as source text, so this guards the guard: the behavioural proof
// (an object target warns once and does not navigate, a string target navigates silently)
// was run in Chromium, and this keeps the check from being dropped by accident.
describe("client router navigation targets", () => {
  it("guards push and replace against a non-string target", () => {
    expect(clientRuntimePart05).toContain('if (typeof to !== "string")');
    expect(clientRuntimePart05).toContain('warnUnsupportedNavigationTarget("push", to)');
    expect(clientRuntimePart05).toContain('warnUnsupportedNavigationTarget("replace", to)');
  });

  it("names the argument it got and the supported form", () => {
    expect(clientRuntimePart05).toContain("an object with path");
    expect(clientRuntimePart05).toContain("the call did nothing and the page did not change");
    expect(clientRuntimePart05).toContain('("/path")');
    expect(clientRuntimePart05).toContain('("/path?x=1#top")');
  });

  it("warns once per distinct argument shape", () => {
    expect(clientRuntimePart05).toContain("const warnedNavigationTargets = new Set();");
    expect(clientRuntimePart05).toContain("if (warnedNavigationTargets.has(key)) return;");
  });
});
