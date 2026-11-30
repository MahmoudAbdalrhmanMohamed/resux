import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function buildFixture(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-server-utils-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", "<template><main>ok</main></template>");
  for (const [file, source] of Object.entries(files)) {
    await write(root, file, source);
  }
  await buildProject(root, path.join(root, ".resux"));
  return path.join(root, ".resux", "server");
}

async function loadHandler(serverDir: string, id: string): Promise<(event: unknown) => unknown> {
  const mod = await import(`${pathToFileURL(path.join(serverDir, "handlers", `${id}.mjs`)).href}?t=${Date.now()}`);
  return mod.default;
}

describe("server/utils auto-import in server handlers", () => {
  it("runs every util kind (function, const, class, helper-calling-helper) inside a real handler", async () => {
    const serverDir = await buildFixture("kinds", {
      "server/utils/math.ts": `import { double } from "./inner";\nexport function triple(n: number) { return n * 3; }\nexport const label = "util-label";\nexport function sixfold(n: number) { return double(triple(n)); }\n`,
      "server/utils/inner.ts": `export function double(n: number) { return n * 2; }\n`,
      "server/utils/box.ts": `export class Box { constructor(public value: number) {} read() { return this.value; } }\n`,
      "server/api/run.get.ts": `export default defineEventHandler((event) => ({ triple: triple(2), label, six: sixfold(1), box: new Box(7).read(), path: event.path }));\n`,
    });
    const handler = await loadHandler(serverDir, "h0");
    expect(await handler({ path: "/api/run", method: "GET", query: {}, params: {}, node: {} })).toEqual({
      triple: 6,
      label: "util-label",
      six: 6,
      box: 7,
      path: "/api/run",
    });
  }, 60000);

  it("keeps a local declaration ahead of the auto-import", async () => {
    const serverDir = await buildFixture("shadow", {
      "server/utils/names.ts": `export function pick() { return "util"; }\nexport function other() { return "util-other"; }\n`,
      "server/api/local.get.ts": `function pick() { return "local"; }\nexport default defineEventHandler(() => [pick(), other()]);\n`,
    });
    const handler = await loadHandler(serverDir, "h0");
    expect(await handler({ path: "/api/local", method: "GET", query: {}, params: {}, node: {} })).toEqual(["local", "util-other"]);
  }, 60000);

  it("adds an import only for utils the handler actually uses", async () => {
    const serverDir = await buildFixture("unused", {
      "server/utils/a.ts": `export function usedUtil() { return 1; }\nexport function unusedUtil() { return 2; }\n`,
      "server/api/one.get.ts": `export default defineEventHandler(() => usedUtil());\n`,
    });
    const source = await readFile(path.join(serverDir, "handlers", "h0.mjs"), "utf8");
    expect(source).toContain("usedUtil");
    expect(source).not.toContain("unusedUtil");
  }, 60000);

  it("does not auto-import utils into pages' server bundle handlers from other folders (utils/ stays out of handlers)", async () => {
    const serverDir = await buildFixture("scope", {
      "utils/shared.ts": `export function sharedOnly() { return 1; }\n`,
      "server/api/s.get.ts": `export default defineEventHandler(() => typeof sharedOnly);\n`,
    });
    const handler = await loadHandler(serverDir, "h0");
    expect(await handler({ path: "/api/s", method: "GET", query: {}, params: {}, node: {} })).toBe("undefined");
  }, 60000);

  it("handles util names that start with a dollar sign", async () => {
    const serverDir = await buildFixture("dollar", {
      "server/utils/money.ts": `export function $fmt(n: number) { return "$" + n; }\n`,
      "server/api/m.get.ts": `export default defineEventHandler(() => $fmt(5));\n`,
    });
    const handler = await loadHandler(serverDir, "h0");
    expect(await handler({ path: "/api/m", method: "GET", query: {}, params: {}, node: {} })).toBe("$5");
  }, 60000);

  it("also reaches server middleware", async () => {
    const serverDir = await buildFixture("mw", {
      "server/utils/tag.ts": `export function tag() { return "mw-util"; }\n`,
      "server/middleware/t.ts": `export default defineServerMiddleware(() => tag());\n`,
    });
    const source = await readFile(path.join(serverDir, "request-middleware", "s0.mjs"), "utf8").catch(() => "");
    expect(source).toContain("tag");
    expect(source).toMatch(/import \{ tag \}/);
  }, 60000);
});
