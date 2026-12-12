import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { resolveVitestCommand } from "../scripts/lib/resolve-vitest.mjs";

// The chunked runner spawns this command once per chunk. A bare "npx" is "npx.cmd" on Windows and cannot be spawned
// without a shell, so every chunk came back with no exit status and the run recorded "exit=null" instead of a result.
// The resolver prefers vitest's own entry point through the running node, and names the shim the platform needs only
// when there is nothing local to run.

describe("resolveVitestCommand", () => {
  // Absolute, because the resolver resolves the override against the repo: a relative base would come back with the
  // working directory's drive on Windows and without it everywhere else.
  const repo = path.resolve(os.tmpdir(), "repo");
  const entry = path.join(repo, "node_modules", "vitest", "vitest.mjs");

  it("runs vitest's own entry point through node when it is installed", () => {
    expect(resolveVitestCommand({ repo, env: {}, fileExists: (p) => p === entry })).toEqual({
      command: process.execPath,
      args: [entry],
    });
  });

  it("runs an override that is a JavaScript entry point through node", () => {
    expect(resolveVitestCommand({ repo, env: { RX_VITEST: "bin/fake-vitest.mjs" }, fileExists: () => false })).toEqual({
      command: process.execPath,
      args: [path.resolve(repo, "bin", "fake-vitest.mjs")],
    });
  });

  it("runs an override that is a command as it is", () => {
    expect(resolveVitestCommand({ repo, env: { RX_VITEST: "/opt/vitest" }, fileExists: () => false })).toEqual({
      command: "/opt/vitest",
      args: [],
    });
  });

  it("names the package runner the way each platform needs it named when vitest is not installed", () => {
    expect(resolveVitestCommand({ repo, env: {}, fileExists: () => false, platform: "win32" })).toEqual({
      command: "npx.cmd",
      args: [],
    });
    expect(resolveVitestCommand({ repo, env: {}, fileExists: () => false, platform: "linux" })).toEqual({
      command: "npx",
      args: [],
    });
  });
});
