import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResux } from "resuxjs/core";
import { startServer } from "../src/cli.ts";

// A page that names a middleware or a layout the project does not have used to build and serve: the route ran with the
// global middleware only, or the page rendered bare, and nothing said so. Both names are static - definePageMeta takes
// JSON-like literals - and both sets are discovered before the pages are compiled, so the build can refuse them.
//
// The middleware check runs after `middleware:extend`, because a module contributes middleware by pushing onto that
// list. A check placed before the hook refuses a name the module just provided, which is the case the second test
// below exists to catch.

const SECRET = "resux-unknown-name-secret-0123456789abcdef";
process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
const roots: string[] = [];

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

interface FixtureOptions {
  pageMeta?: string;
  middlewareFiles?: string[];
  /** A local module that contributes a middleware named `extra` through middleware:extend. */
  moduleAddsMiddleware?: boolean;
}

async function fixture(options: FixtureOptions = {}): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unknown-name-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "layouts"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "unknown-name", private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
  await writeFile(path.join(root, "layouts", "default.vue"), '<template><div data-layout="default"><slot /></div></template>');
  for (const file of options.middlewareFiles ?? []) {
    await writeFile(path.join(root, "middleware", file), "export default defineResuxRouteMiddleware(() => {})");
  }
  const meta = options.pageMeta ? `<script setup>definePageMeta(${options.pageMeta})</script>` : "";
  await writeFile(path.join(root, "pages", "index.vue"), `${meta}<template><main><span>page body</span></main></template>`);

  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");

  return root;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function build(root: string) {
  return spawnSync(process.execPath, [path.resolve(process.cwd(), "dist", "bin.js"), "build"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
  });
}

describe("a middleware name the project does not have", () => {
  it("fails the build, naming the middleware and the ones that exist", async () => {
    const built = build(await fixture({ pageMeta: '{ middleware: "authh" }', middlewareFiles: ["auth.ts"] }));
    const output = `${built.stdout}${built.stderr}`;
    expect(built.status, output.slice(-1500)).not.toBe(0);
    expect(output).toContain("authh");
    expect(output).toContain("auth");
  }, 180_000);

  it("accepts a middleware a module contributed through middleware:extend", async () => {
    const root = await fixture({ pageMeta: '{ middleware: "extra" }', middlewareFiles: ["auth.ts"] });
    // A module contributes middleware by pushing onto this list at build time, so the check has to run after the hook.
    // The hook is registered here rather than through a module file: same list, same order, no second build path.
    const hooks = createResux({ rootDir: root, buildDir: path.join(root, ".resux"), config: {} }).hooks;
    hooks.hook("middleware:extend", (payload) => {
      const base = payload.middleware[0];
      payload.middleware.push({ ...base, id: "moduleExtra", name: "extra" });
    });
    await buildProject(root, path.join(root, ".resux"), { hooks });
    // The point is that the build accepted the name, so the assertion is on the artifact that proves it ran: the
    // generated manifest carries the module's entry beside the file's own.
    const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
    expect(manifest).toContain('name: "extra"');
  }, 180_000);

  it("still builds when a middleware file is defined and no page names it", async () => {
    const built = build(await fixture({ middlewareFiles: ["unused.ts"] }));
    expect(built.status, `${built.stdout}${built.stderr}`.slice(-1500)).toBe(0);
  }, 180_000);
});

describe("a layout name the project does not have", () => {
  it("fails the build, naming the layout and the ones that exist", async () => {
    const built = build(await fixture({ pageMeta: '{ layout: "nosuchlayout" }' }));
    const output = `${built.stdout}${built.stderr}`;
    expect(built.status, output.slice(-1500)).not.toBe(0);
    expect(output).toContain("nosuchlayout");
    expect(output).toContain("default");
  }, 180_000);

  it("applies a layout the project does have", async () => {
    // The gate accepts any name it knows, so the failure this pins is the opposite one: a known name being accepted and
    // then not applied. A test that only checked the typo case would pass if the gate refused every string layout, and
    // the page would render bare without anyone noticing - which is the behaviour this branch is about.
    const root = await fixture({ pageMeta: '{ layout: "default" }' });
    const built = build(root);
    expect(built.status, `${built.stdout}${built.stderr}`.slice(-1500)).toBe(0);

    const port = await freePort();
    const server = await startServer({
      appRoot: root,
      outDir: path.join(root, ".resux"),
      port,
      host: "127.0.0.1",
      open: false,
      https: false,
      dev: false,
      label: "start",
      buildOptions: {},
      securityHeaders: false,
    });
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("page body");
      expect(html).toContain('data-layout="default"');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 180_000);

  it("still builds when the page asks for no layout", async () => {
    const built = build(await fixture({ pageMeta: "{ layout: false }" }));
    expect(built.status, `${built.stdout}${built.stderr}`.slice(-1500)).toBe(0);
  }, 180_000);
});
