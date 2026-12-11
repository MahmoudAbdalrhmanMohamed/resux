import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveNpmCommand } from "../scripts/lib/resolve-npm.mjs";

// A spawn that searches PATH for a bare "npm" can run whatever that name resolves to. The resolver prefers the
// absolute path npm records for itself, then the npm beside the running node, and only then a bare name.

describe("resolveNpmCommand", () => {
  // The fallback looks for npm's shim beside the running node, and that shim's name is platform-specific. Derive the
  // expected path with the same rule so this case tests the fallback rather than one platform's spelling of it.
  const npmShimName = process.platform === "win32" ? "npm.cmd" : "npm";
  const nodePath = process.platform === "win32" ? "C:\\Program Files\\nodejs\\node.exe" : "/usr/bin/node";
  const besideNode = path.join(path.dirname(nodePath), npmShimName);

  const tempDir = mkdtempSync(path.join(os.tmpdir(), "resux-npm-"));
  const cliPath = path.join(tempDir, "npm-cli.js");
  const shimPath = path.join(tempDir, "npm");
  writeFileSync(cliPath, "// npm cli\n");
  writeFileSync(shimPath, "#!/bin/sh\n");

  it("runs a JavaScript entry point through node", () => {
    expect(resolveNpmCommand({ npm_execpath: cliPath }, "/usr/bin/node", (p) => p === cliPath)).toEqual({
      command: "/usr/bin/node",
      args: [cliPath],
    });
  });

  it("runs a shell shim as it is", () => {
    expect(resolveNpmCommand({ npm_execpath: shimPath }, "/usr/bin/node", (p) => p === shimPath)).toEqual({
      command: shimPath,
      args: [],
    });
  });

  it("falls back to the npm beside the running node", () => {
    expect(resolveNpmCommand({}, nodePath, (p) => p === besideNode)).toEqual({ command: besideNode, args: [] });
  });

  it("ignores a relative npm_execpath", () => {
    expect(resolveNpmCommand({ npm_execpath: "npm" }, nodePath, (p) => p === besideNode).command).toBe(besideNode);
  });
});
