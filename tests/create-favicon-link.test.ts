import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCreateResux } from "../src/create.js";

describe("scaffold favicon link", () => {
  let tempRoot: string;
  let cwd: string;

  beforeEach(async () => {
    cwd = process.cwd();
    tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-create-favicon-"));
    process.chdir(tempRoot);
  });

  afterEach(async () => {
    process.chdir(cwd);
    await rm(tempRoot, { recursive: true, force: true });
  });

  it.each(["default", "minimal"])("links the shipped favicon in the %s template", async (template) => {
    await runCreateResux(["app", "--template", template, "--yes", "--no-install"]);
    const root = path.join(tempRoot, "app");
    expect((await stat(path.join(root, "public", "favicon.svg"))).isFile()).toBe(true);
    const config = await readFile(path.join(root, "resux.config.ts"), "utf8");
    expect(config).toContain('{ rel: "icon", type: "image/svg+xml", href: "/favicon.svg" }');
  });
});
