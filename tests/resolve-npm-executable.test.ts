import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveNpmCommand } from "../scripts/lib/resolve-npm.mjs";

// A spawn that searches PATH for a bare "npm" can run whatever that name resolves to. The resolver prefers the
// absolute path npm records for itself, then the npm beside the running node, and only then a bare name.

describe("resolveNpmCommand", () => {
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
    const besideNode = path.join("/usr/bin", "npm");
    expect(resolveNpmCommand({}, "/usr/bin/node", (p) => p === besideNode)).toEqual({ command: besideNode, args: [] });
  });

  it("ignores a relative npm_execpath", () => {
    const besideNode = path.join("/usr/bin", "npm");
    expect(resolveNpmCommand({ npm_execpath: "npm" }, "/usr/bin/node", (p) => p === besideNode).command).toBe(besideNode);
  });
});
