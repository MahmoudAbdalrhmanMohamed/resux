import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertLlmsFullAnswerable } from "../src/aeo/llms.js";

// `/llms-full.txt` reaches a reader one of two ways: as a file a static build writes into `.output/public`, or through
// the request-time handler the aeo module registers on a server target, where the build holds no prerendered HTML. A
// build that ends with neither answers 404 for a file the project asked for, and before this check existed the module
// logged a line claiming a request-time handler would serve it even on a target that has none.
//
// The decision is asserted here directly, and the target it has to stay honest on - a node build, where the file is
// deliberately absent and the handler is the answer - is asserted on a real build.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a build that promises llms-full.txt has to answer it", () => {
  it("refuses a build with pages and neither answer, and names the target", () => {
    expect(() =>
      assertLlmsFullAnswerable({ routes: ["/", "/about"], fileWritten: false, handlerRegistered: false, target: "static" }),
    ).toThrow(/llmsFullTxt is on and this build answers no \/llms-full\.txt\. Deploy target: static\./);
  });

  it("accepts the file a static build writes", () => {
    expect(() =>
      assertLlmsFullAnswerable({ routes: ["/"], fileWritten: true, handlerRegistered: false, target: "static" }),
    ).not.toThrow();
  });

  it("accepts the handler a server target answers through, with no file on disk", () => {
    expect(() =>
      assertLlmsFullAnswerable({ routes: ["/"], fileWritten: false, handlerRegistered: true, target: "node" }),
    ).not.toThrow();
  });

  it("says nothing when the site has no page to describe", () => {
    expect(() =>
      assertLlmsFullAnswerable({ routes: [], fileWritten: false, handlerRegistered: false, target: "static" }),
    ).not.toThrow();
  });
});

/** The default template with the aeo module on and the target this test needs, built by the app's own CLI. */
async function buildApp(target: "node" | "static"): Promise<{ root: string; stdout: string; status: number | null }> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-aeo-answerable-${target}-`));
  roots.push(root);
  await cp(path.join(REPO_ROOT, "templates", "default"), root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: `aeo-answerable-${target}`, private: true, type: "module" }));
  const configPath = path.join(root, "resux.config.ts");
  const config = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    config
      .replace('"resux:performance"', '"resux:performance", "resuxjs/aeo"')
      .replace('"resuxjs/fonts"', '["resuxjs/fonts", { autoScan: false }]')
      .replace(
        "export default defineResuxConfig({",
        `export default defineResuxConfig({\n  deploy: { target: "${target}" },\n  aeo: { siteUrl: "https://example.com", name: "Example" },`,
      ),
    "utf8",
  );
  const modules = path.join(root, "node_modules");
  await mkdir(modules, { recursive: true });
  for (const entry of await readdir(path.join(REPO_ROOT, "node_modules"))) {
    if (entry === ".bin" || entry === "resuxjs") continue;
    await symlink(path.join(REPO_ROOT, "node_modules", entry), path.join(modules, entry), "dir").catch(() => undefined);
  }
  await symlink(REPO_ROOT, path.join(modules, "resuxjs"), "dir");
  const build = spawnSync(process.execPath, [path.join(REPO_ROOT, "dist", "bin.js"), "build"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", RESUX_HALAL_REPORT_SIGNING_SECRET: "aeo-answerable-secret-at-least-32-chars" },
  });
  return { root, stdout: `${build.stdout ?? ""}${build.stderr ?? ""}`, status: build.status };
}

describe("on a server target the handler is the answer, and the build says so", () => {
  it("builds with no llms-full.txt file and the handler registered", async () => {
    const { root, stdout, status } = await buildApp("node");
    expect(status, `the node build failed, so nothing was decided: ${stdout.split("\n").filter(Boolean).slice(-3).join(" ")}`).toBe(0);
    // The premise: this target has no file, so the check has to accept the handler or it would refuse every node build.
    expect(existsSync(path.join(root, ".output", "public", "llms-full.txt")), "a node build wrote llms-full.txt after all").toBe(false);
    expect(
      existsSync(path.join(root, ".resux-nitro", "modules", "aeo-llms-full.mjs")),
      "the node build registered no request-time handler, so /llms-full.txt would answer 404",
    ).toBe(true);
    expect(stdout).toContain("Registered 1 module Nitro handler(s): /llms-full.txt");
    // And the line the module prints when there is no HTML is true of this target: it has the handler it names.
    expect(stdout).toContain("/llms-full.txt is served by the request-time handler instead");
  }, 300_000);
});
