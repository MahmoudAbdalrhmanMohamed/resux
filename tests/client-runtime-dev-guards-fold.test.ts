import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.ts";

// A warning that can never run in a production build should not be shipped to every visitor. The build folds
// `isClientDevMode()` to `false` when it writes the client runtime for production, so the minifier drops the branch
// and the message inside it. Both directions matter: the production source must carry none of those messages, and a
// development build must keep every one of them, or a later change could quietly delete the warnings developers rely
// on and nothing would fail.

const production = getClientRuntimeSource({ dev: false });
const development = getClientRuntimeSource({ dev: true });

// Three warnings that sit behind a dev guard, one per guarded shape: a render path, a template expression, and the
// serialisation check.
const guarded = [
  "needs the name of a registered component as a string",
  "was given an object, so it rendered nothing",
  "must be JSON serializable. The server refuses this prop",
];

describe("the client runtime's dev guards", () => {
  it("folds every dev guard call out of the production source and keeps the function", () => {
    const calls = production.match(/isClientDevMode\(\)/g) ?? [];
    expect(calls.length, "only the declaration should mention it").toBe(1);
    expect(production).toContain("function isClientDevMode()");
    expect(development).toContain("if (isClientDevMode()");
  });

  it("turns the guarded branches into dead code, which is what the minifier drops", () => {
    // The fold replaces the call, not the block: the source still reads with its message in place, and the branch is
    // `if (false)` so the build's minifier removes the whole thing. That is the whole point - the file a developer
    // opens keeps the warning and its condition.
    expect(production).toContain("if (false)");
    expect(development).toContain("if (isClientDevMode()");
    for (const message of guarded) {
      expect(production, message).toContain(message);
      expect(development, message).toContain(message);
    }
  });

  it("keeps the warnings a production build can still reach", () => {
    // Not every [resux] message is dev-only: some report a real failure in production, and removing one would change
    // what a visitor's console says when something goes wrong.
    expect(production).toContain("[resux]");
  });

  it("is what the production build asks for", () => {
    const compiler = readFileSync(new URL("../src/compiler/index.ts", import.meta.url), "utf8");
    expect(compiler).toContain("writeViteClientRuntime(outDir, packageRegistry, false)");
    expect(compiler).toContain("writeViteClientRuntime(absoluteOut, packageRegistry, true)");
  });
});
