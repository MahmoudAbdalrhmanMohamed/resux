import { describe, expect, it, vi } from "vitest";
import { resolveIconSync } from "../src/icons/resolver.js";

// The companion to icons-resolver-missing-node-sources-warning.test.ts, in its own file on purpose: that warning is
// raised once per process, so a test sharing its module graph would pass here because the flag was already set rather
// than because the built-in static set answered. With a fresh graph, this only passes if the warning is raised where
// the lookup actually falls through, not on every resolution.
describe("a resolver with no Node icon sources, asked for a built-in icon", () => {
  it("stays quiet, because nothing was downgraded", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(resolveIconSync("hamburger")).not.toBeNull();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
