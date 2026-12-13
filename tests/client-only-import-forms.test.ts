import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A build-and-serve check for every form a static clientOnly import can take. Each package's own code reads window, so
// a form that is not stubbed either fails the build or runs the package during SSR. Both are checked: the build has to
// finish, the page has to answer 200 without the server ever evaluating the package, and the package's marker must not
// reach the server output.
//
// The default-plus-namespace form is built on its own: it is the one that used to emit `const thing * as ns = ...`, a
// syntax error that stops the build before anything is written, and a build that stops cannot show which of the other
// forms leaked. The other four share a project, which builds either way.

const LEAK_PACKAGES = [
  { name: "rx-form-bare", marker: "MARK_BARE_9a7", page: "/form-b" },
  { name: "rx-form-export-star", marker: "MARK_EXPORT_STAR_2e5", page: "/form-c" },
  { name: "rx-form-reexport", marker: "MARK_REEXPORT_7b3", page: "/form-d" },
  { name: "rx-form-dynamic", marker: "MARK_DYNAMIC_5d8", page: "/form-e" },
];

const DEFAULT_NS = { name: "rx-form-default-ns", marker: "MARK_DEFAULT_NS_4c1", page: "/form-a" };

const LEAK_PAGES: Record<string, string> = {
  "pages/form-b.vue": `<script setup>\nimport 'rx-form-bare';\nconst shown = 'b';\n</script>\n<template><main>{{ shown }}</main></template>\n`,
  "pages/form-c.vue": `<script>\nexport * from 'rx-form-export-star';\n</script>\n<template><main>c</main></template>\n`,
  "pages/form-d.vue": `<script>\nexport { marker as reexported } from 'rx-form-reexport';\n</script>\n<template><main>d</main></template>\n`,
  "pages/form-e.vue": `<script setup>\nconst load = () => import('rx-form-dynamic');\nconst shown = typeof load;\n</script>\n<template><main>{{ shown }}</main></template>\n`,
};

const DEFAULT_NS_PAGE = `<script setup>\nimport thing, * as ns from 'rx-form-default-ns';\nconst shown = thing.marker ?? ns.marker;\n</script>\n<template><main>a {{ shown }}</main></template>\n`;

type Fixture = { root: string; origin: string; log: string[]; error?: Error };

const fixtures: Fixture[] = [];
const closers: Array<() => Promise<void>> = [];

afterAll(async () => {
  for (const close of closers.splice(0)) await close();
  for (const fixture of fixtures.splice(0)) await rm(fixture.root, { recursive: true, force: true });
});

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

async function serverSources(root: string): Promise<string[]> {
  const files = [
    ...(await walk(path.join(root, ".resux", "server"))),
    ...(await walk(path.join(root, ".resux", "server-bundle"))),
  ].filter((file) => /\.(mjs|js)$/.test(file));
  return Promise.all(files.map((file) => readFile(file, "utf8")));
}

async function buildFixture(
  packages: Array<{ name: string; marker: string }>,
  pages: Record<string, string>,
): Promise<Fixture> {
  const root = path.join(os.tmpdir(), `resux-client-only-forms-${Date.now()}-${fixtures.length}`);
  const log: string[] = [];
  const fixture: Fixture = { root, origin: "", log };
  fixtures.push(fixture);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "client-only-forms", private: true, type: "module" }));
  for (const entry of packages) {
    const dir = path.join(root, "node_modules", entry.name);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "package.json"),
      JSON.stringify({ name: entry.name, version: "1.0.0", type: "module", main: "index.js" }),
    );
    await writeFile(
      path.join(dir, "index.js"),
      `const w = window.innerWidth;\nexport const marker = '${entry.marker}';\nexport default { marker: '${entry.marker}' };\n`,
    );
  }
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default { packages: { clientOnly: ${JSON.stringify(packages.map((entry) => entry.name))} } };\n`,
  );
  for (const [file, contents] of Object.entries(pages)) {
    await writeFile(path.join(root, file), contents);
  }
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    await buildProject(root);
  } catch (error) {
    return { ...fixture, error: error as Error };
  } finally {
    console.warn = origWarn;
  }
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    nodeHandler(request, response);
  });
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    log.push(args.map(String).join(" "));
  };
  closers.push(async () => {
    console.error = origError;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  fixture.origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  return fixture;
}

describe("every import form of a clientOnly package", () => {
  let defaultNs: Fixture;
  let leak: Fixture;

  it("builds a project whose default-plus-namespace import is stubbed", async () => {
    defaultNs = await buildFixture([DEFAULT_NS], { "pages/form-a.vue": DEFAULT_NS_PAGE });
    expect(defaultNs.error?.message).toBeUndefined();
  }, 180000);

  it("builds a project using the other four forms", async () => {
    leak = await buildFixture(LEAK_PACKAGES, LEAK_PAGES);
    expect(leak.error?.message).toBeUndefined();
  }, 180000);

  it("keeps the default-plus-namespace package out of the server output", async () => {
    const sources = await serverSources(defaultNs.root);
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.filter((source) => source.includes(DEFAULT_NS.marker))).toHaveLength(0);
  });

  it("serves the default-plus-namespace page without evaluating the package", async () => {
    const response = await fetch(`${defaultNs.origin}${DEFAULT_NS.page}`);
    expect(response.status).toBe(200);
    expect(defaultNs.log.join("\n")).not.toContain("window is not defined");
  });

  for (const entry of LEAK_PACKAGES) {
    it(`keeps ${entry.name} out of the server output`, async () => {
      const sources = await serverSources(leak.root);
      expect(sources.length).toBeGreaterThan(0);
      // The marker is the package's own code, not its name: the config legitimately names the package.
      expect(sources.filter((source) => source.includes(entry.marker))).toHaveLength(0);
    });
  }

  it("serves the other four pages without evaluating any of the packages", async () => {
    for (const entry of LEAK_PACKAGES) {
      const response = await fetch(`${leak.origin}${entry.page}`);
      expect(response.status, `${entry.name} on ${entry.page}`).toBe(200);
    }
    expect(leak.log.join("\n")).not.toContain("window is not defined");
  });
});
