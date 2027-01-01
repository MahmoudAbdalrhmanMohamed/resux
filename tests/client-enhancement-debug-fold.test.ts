import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// isEnhancementDebugEnabled gates console diagnostics in the client: the enhancement manifest failure warning and the
// idle warning. In a production build it can only answer false - import.meta.env.DEV is false there and nothing sets
// the query flag - so the production body folds it to false and the minifier drops the calls, and the function with
// them. The dev build keeps every message.
//
// The fold must not reach a guard: the checks that throw on a real mistake never call it, and this pins that.

const production = getClientRuntimeSource({ dev: false });
const development = getClientRuntimeSource({ dev: true });

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("the production client body folds the enhancement debug switch", () => {
  it("keeps the declaration and removes every call", () => {
    expect(count(development, "isEnhancementDebugEnabled()"), "the dev build keeps the calls").toBe(4);
    expect(count(production, "isEnhancementDebugEnabled()"), "production keeps only the declaration").toBe(1);
    expect(production).toContain("function isEnhancementDebugEnabled()");
  });

  it("keeps the idle warning's string, which still reaches the DOM", () => {
    // Only the console.warn is folded; the same text is set as an attribute and dispatched as an event.
    expect(production).toContain("stayed idle for 5s");
    expect(production).toContain('data-rx-enhancement-error');
  });

  it("leaves every guard that throws on a real mistake called as often as development calls it", () => {
    // The fold is a text replacement, so a pattern that is too wide neuters a guard while leaving its name in the body,
    // and a presence check would not notice: the widened body still contains the identifier. What the fold promises is
    // that it only removes console diagnostics, so each guard must be called the same number of times in production as
    // in development. The counts below are 6, 8 and 2 on both sides.
    for (const guard of [
      "assertEnhancementOptionsSerializable(",
      "assertJsonSerializable(",
      "normalizeEnhancementOptionsInput(",
    ]) {
      expect(count(production, guard), guard + " is called as often in production as in development").toBe(count(development, guard));
      expect(count(production, guard), guard + " should still be called").toBeGreaterThan(0);
    }
    expect(production).toContain("must be a JSON-serializable plain object");
  });

  it("still folds the dev-mode guard", () => {
    expect(count(development, "isClientDevMode()")).toBeGreaterThan(1);
    expect(count(production, "isClientDevMode()")).toBe(1);
  });
});
