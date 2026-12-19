import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCreateResux } from "../src/create.js";

// `npm audit --omit=dev` on a fresh scaffold reported one high and five moderate advisories, all of them from two
// build-time chains nitro pulls in: archiver -> readdir-glob 3 -> minimatch 10, and @vercel/nft ->
// @mapbox/node-pre-gyp -> tar 7. No upstream release clears either one yet - archiver still pins readdir-glob ^3 and
// node-pre-gyp still pins tar ^7 - so the scaffold pins the patched versions itself. A scaffold is the root of its own
// install, which is the only place an `overrides` entry is honoured for that install, and this is the same block that
// already pins undici and nitro's rollup-plugin-visualizer.
//
// These assertions are on the generated file, not on a registry read: they pin the two entries so a later edit cannot
// drop them silently, and so the versions stay visible when the upstream packages move and the pins should go.

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffoldPackageJson(name: string, template?: string): Promise<Record<string, unknown>> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), `resux-${name}-`));
  roots.push(tempRoot);
  const cwd = process.cwd();
  process.chdir(tempRoot);
  try {
    await runCreateResux(template ? [name, "--template", template, "--yes", "--no-install"] : [name, "--yes", "--no-install"]);
  } finally {
    process.chdir(cwd);
  }
  const contents = await readFile(path.join(tempRoot, name, "package.json"), "utf8");
  return JSON.parse(contents) as Record<string, unknown>;
}

describe("the scaffold's audit overrides", () => {
  it("pins readdir-glob and tar in the default template", async () => {
    const packageJson = await scaffoldPackageJson("audit-default");
    const overrides = packageJson.overrides as Record<string, unknown>;

    expect(overrides["readdir-glob"]).toBe("^4.0.0");
    expect(overrides.tar).toBe("^8.1.10");
  });

  it("carries the same pins in the other starters", async () => {
    for (const template of ["minimal", "full"]) {
      const packageJson = await scaffoldPackageJson(`audit-${template}`, template);
      const overrides = packageJson.overrides as Record<string, unknown>;

      expect(overrides["readdir-glob"]).toBe("^4.0.0");
      expect(overrides.tar).toBe("^8.1.10");
    }
  });

  it("keeps the pins the scaffold already carried", async () => {
    const packageJson = await scaffoldPackageJson("audit-existing");
    const overrides = packageJson.overrides as Record<string, unknown>;

    expect(overrides.undici).toBe("^6.21.1");
    expect(overrides.nitropack).toEqual({ "rollup-plugin-visualizer": "6.0.11" });
  });
});
