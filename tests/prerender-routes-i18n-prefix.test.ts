import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const binFile = path.resolve(__dirname, "../dist/bin.js");

// With i18n strategy "prefix" the pages live at /en and /en/about. A hand-written prerender.routes of "/" and "/about"
// is requested as written, matches no page, and prerendered nothing without a word. The prepare step now names them.

const tempRoots: string[] = [];
afterEach(async () => {
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(routes: string[], strategy: string, target = "static"): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-prerender-i18n-"));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n");
  await writeFile(path.join(root, "pages", "about.vue"), "<template><main>About</main></template>\n");
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name: "prerender-i18n", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }),
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ modules: [\"resuxjs/i18n\"], deploy: { target: "${target}" }, i18n: { defaultLocale: "en", strategy: "${strategy}", locales: [{ code: "en", name: "English" }, { code: "ar", name: "Arabic" }], messages: {} } })\n`,
  );
  await writeFile(
    path.join(root, "nitro.config.ts"),
    `export default defineNitroConfig({\n  prerender: {\n    crawlLinks: true,\n    routes: ${JSON.stringify(routes)}\n  }\n});\n`,
  );
  return root;
}

async function prepare(root: string): Promise<string> {
  const { stdout, stderr } = await execFileAsync(process.execPath, [binFile, "prepare", root], { timeout: 90_000 });
  return stdout + stderr;
}

describe("prerender.routes under an i18n prefix strategy", () => {
  it("names the routes that no page answers and suggests the localized ones", async () => {
    const output = await prepare(await project(["/", "/about"], "prefix"));
    expect(output).toContain("prerender.routes");
    expect(output).toContain('"/"');
    expect(output).toContain('"/about"');
    expect(output).toContain("/en/about");
    // Each line names its route and why it matched nothing: the pages that exist carry a locale prefix.
    expect(output).toMatch(/"\/about": the pages are [^\n]*"\/en\/about"/);
  });

  // A route with nothing resembling it at all is a different problem from a prefix mismatch, and the line says which.
  it("says when nothing answers the path at all", async () => {
    const output = await prepare(await project(["/missing"], "prefix"));
    expect(output).toMatch(/"\/missing": no page answers this path/);
  });

  it("is quiet when the listed routes are real pages", async () => {
    const output = await prepare(await project(["/en", "/en/about"], "prefix"));
    expect(output).not.toContain("no page answers");
  });

  // The warning is about a route no page answers, not about the deploy target. A project that prerenders through a
  // static preset on a host, or that prerenders while building for node, is asked for the same routes and gets the
  // same nothing, so it has to hear the same warning: gating it behind deploy.target === "static" is how it came to
  // print nothing in the build it was written for.
  it("names them for a project whose target is not static", async () => {
    const output = await prepare(await project(["/", "/about"], "prefix", "node"));
    expect(output).toContain("no page answers");
    expect(output).toContain('"/about"');
  });

  it("is quiet when the strategy leaves the default locale unprefixed", async () => {
    const output = await prepare(await project(["/", "/about"], "prefix_except_default"));
    expect(output).not.toContain("no page answers");
  });
});
