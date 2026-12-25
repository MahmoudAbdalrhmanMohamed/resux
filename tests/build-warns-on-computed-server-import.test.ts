import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// A deployment carries the packages the build traced. A server module that imports a name built at run time is not one
// of them: the bundler leaves the call alone, the package is not copied, and the route answers 500 at request time on a
// deploy that reported success. The build says so once per module, and only for the shape it cannot follow.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

const computed = (name: string): string =>
  `export default defineEventHandler(async () => {\n  const target = ["pico", "colors"].join("");\n  const mod = await import(target);\n  return { ok: Boolean(mod) };\n});\n`;

async function app(files: { handler?: string; middleware?: string; plugin?: string }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-computed-import-"));
  roots.push(root);
  await symlink(path.join(process.cwd(), "node_modules"), path.join(root, "node_modules"), "dir");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await mkdir(path.join(root, "server", "middleware"), { recursive: true });
  await mkdir(path.join(root, "plugins"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  if (files.handler) await writeFile(path.join(root, "server", "api", "dyn.ts"), files.handler, "utf8");
  if (files.middleware) await writeFile(path.join(root, "server", "middleware", "trace.ts"), files.middleware, "utf8");
  if (files.plugin) await writeFile(path.join(root, "plugins", "dyn.ts"), files.plugin, "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
  return root;
}

async function build(root: string): Promise<string> {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await buildProject(root, path.join(root, ".resux"), { server: "bundle" } as never);
    return warn.mock.calls.map((call) => String(call[0])).join("\n");
  } finally {
    warn.mockRestore();
  }
}

describe("a server module the build cannot follow", () => {
  it("warns once per module, naming it, in a handler, a middleware and a plugin", async () => {
    const root = await app({
      handler: computed("handler"),
      middleware: computed("middleware"),
      plugin: computed("plugin"),
    });
    const said = await build(root);
    for (const module of ["server/api/dyn.ts", "server/middleware/trace.ts", "plugins/dyn.ts"]) {
      expect(said.match(new RegExp(`${module.replace(/[.]/g, "\\.")} imports a module by a name built at run time`, "g")) ?? []).toHaveLength(1);
    }
  }, 180_000);

  it("says nothing for a literal dynamic import, which the build follows", async () => {
    const literal = 'export default defineEventHandler(async () => {\n  const mod = await import("resuxjs/runtime");\n  return { ok: Boolean(mod) };\n});\n';
    const root = await app({ handler: literal, middleware: literal, plugin: literal });
    const said = await build(root);
    expect(said).not.toMatch(/imports a module by a name built at run time/);
  }, 180_000);
});
