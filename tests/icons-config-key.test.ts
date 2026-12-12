import { describe, expect, it } from "vitest";
import iconsModule from "../src/icons/index.js";

// The changelog and the reference tell a project to write `icons: { collections: [...] }` next to
// `modules: ["resuxjs/icons"]`. A module only reads that block when it declares the config key: without it the key is
// reported as unrecognised and the module's options fall back to their defaults, so the documented shape is a silent
// no-op on a feature whose whole point is failing loudly. The build-side proof is in the reference example; this pins the
// declaration that makes it work.
describe("the icons module declares the config key the docs use", () => {
  it("reads its options from the top-level icons key", () => {
    expect((iconsModule as { meta?: { configKey?: string } }).meta?.configKey).toBe("icons");
  });

  it("still exposes the options a project writes there", () => {
    const defaults = (iconsModule as { defaults?: { collections?: unknown } }).defaults;
    expect(defaults?.collections).toEqual([]);
  });
});
