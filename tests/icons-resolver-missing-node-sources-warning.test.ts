import { describe, expect, it, vi } from "vitest";
import { resolveIconSync } from "../src/icons/resolver.js";

// Importing the resolver directly, as resuxjs/dist/icons/resolver.js, bypasses the package entry that registers the
// Node icon sources. Custom collections and installed @iconify-json packages are then silently unavailable: the lookup
// falls through to the built-in static set and, for anything else, to a network fetch, with no error anywhere. This
// records the warning that says so, because the person who hits it is the person who will not read the docs.
//
// This file imports the resolver and nothing else, so the registry is empty the way it is for that consumer.

describe("a resolver with no Node icon sources registered", () => {
  it("warns once, naming the package entry, when a name it cannot answer falls through", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(resolveIconSync("acme:not-installed-anywhere")).toBeNull();

    const messages = warn.mock.calls.map((call) => String(call[0]));
    expect(messages.some((message) => message.includes("resux-icons") && message.includes("package entry"))).toBe(true);

    // One warning per process, not one per icon.
    resolveIconSync("acme:also-missing");
    expect(warn.mock.calls.length).toBe(1);
    warn.mockRestore();
  });
});
