import { afterEach, describe, expect, it, vi } from "vitest";

// The browser half of the lazy storage, in its own file on purpose: the module caches its storage on first use, so a
// case that removes the Node hook after the other cases have run would find the cache already populated and pass
// without ever reaching the fallback. Fresh module state is the only way to exercise it, and it was measured by
// mutation: replacing the fallback with a throw leaves the other file green and fails this one.
//
// The hook is removed from `process`, not `process` from the globals. The module treats "no process" and "a process
// with no getBuiltinModule" as the same case, and deleting the global takes the runner's own rpc down with it: vitest
// sets `process.nextTick` between the cases and the suite then exits 1 on an unhandled TypeError after everything
// passed.
const nodeProcess = process as typeof process & { getBuiltinModule?: (id: string) => unknown };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("resux kit with no process.getBuiltinModule", () => {
  it("runs the work instead of throwing when no storage can be constructed", async () => {
    vi.resetModules();
    const original = nodeProcess.getBuiltinModule;
    Object.defineProperty(nodeProcess, "getBuiltinModule", { value: undefined, configurable: true, writable: true });
    try {
      const kit = await import("../src/kit/index.js");
      const context = { addComponent: () => undefined } as never;
      expect(kit.withResuxKitContext(context, () => 42)).toBe(42);
      // And the context helpers still refuse outside a run, rather than reading a store that is not there.
      expect(() => kit.addComponent("Card")).toThrow(/outside of a module setup context/);
    } finally {
      Object.defineProperty(nodeProcess, "getBuiltinModule", { value: original, configurable: true, writable: true });
    }
  });
});
