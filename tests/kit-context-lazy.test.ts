import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { addComponent, withResuxKitContext } from "../src/kit/index.js";

// resuxjs/theme imports defineResuxModule from kit, and useTheme lives in the same module, so a client component that
// calls useTheme pulls kit into the browser graph. kit used to import node:async_hooks at module scope and construct an
// AsyncLocalStorage there, which put a Node builtin in that graph and printed "externalized for browser compatibility"
// on every page using it.
//
// The storage is constructed on first use from process.getBuiltinModule, which only exists in Node. These cases hold
// both halves: the context still works where it is available, and kit no longer imports the builtin at all.
describe("resux kit context storage", () => {
  it("carries the module context while the work runs", () => {
    const calls: string[] = [];
    const context = { addComponent: (component: unknown) => calls.push(String(component)) } as never;

    const result = withResuxKitContext(context, () => {
      addComponent("Card");
      return "done";
    });

    expect(result).toBe("done");
    expect(calls).toEqual(["Card"]);
  });

  it("does not leak the context outside the run", () => {
    const context = { addComponent: () => undefined } as never;
    withResuxKitContext(context, () => addComponent("Card"));

    expect(() => addComponent("Card")).toThrow(/outside of a module setup context/);
  });

  it("runs the work when no storage can be constructed", async () => {
    const context = { addComponent: () => undefined } as never;
    // A browser bundle has no process.getBuiltinModule. Simulating that here proves the fallback still runs the work
    // rather than throwing, which is the other half of removing the static import.
    const original = (globalThis as { process?: unknown }).process;
    try {
      Object.defineProperty(globalThis, "process", { value: undefined, configurable: true });
      expect(withResuxKitContext(context, () => 42)).toBe(42);
    } finally {
      Object.defineProperty(globalThis, "process", { value: original, configurable: true });
    }
  });

  it("imports no Node builtin at module scope", () => {
    const source = readFileSync(path.resolve("src/kit/index.ts"), "utf8");
    expect(source).not.toMatch(/^import .*node:/m);
    expect(source).toContain("getBuiltinModule");
  });
});
