import { describe, expect, it, vi } from "vitest";

// The browser half of the lazy storage, in its own file on purpose: the module caches its storage on first use, so a
// case that sets process to undefined after the other cases have run would find the cache already populated and pass
// without ever reaching the fallback. Fresh module state is the only way to exercise it, and it was measured by
// mutation: replacing the fallback with a throw leaves the other file green and fails this one.
describe("resux kit with no process.getBuiltinModule", () => {
  it("runs the work instead of throwing when no storage can be constructed", async () => {
    vi.resetModules();
    const original = (globalThis as { process?: unknown }).process;
    Object.defineProperty(globalThis, "process", { value: undefined, configurable: true });
    try {
      const kit = await import("../src/kit/index.js");
      const context = { addComponent: () => undefined } as never;
      expect(kit.withResuxKitContext(context, () => 42)).toBe(42);
      // And the context helpers still refuse outside a run, rather than reading a store that is not there.
      expect(() => kit.addComponent("Card")).toThrow(/outside of a module setup context/);
    } finally {
      Object.defineProperty(globalThis, "process", { value: original, configurable: true });
    }
  });
});
