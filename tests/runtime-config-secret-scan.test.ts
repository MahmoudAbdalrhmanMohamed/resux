import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function buildWithConfig(configBody: string): Promise<string[]> {
  const root = path.join(os.tmpdir(), `resux-secret-scan-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig(${configBody})`,
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await buildProject(root);
    return warn.mock.calls.map((call) => String(call[0]));
  } finally {
    warn.mockRestore();
  }
}

function buildWithPublicConfig(publicConfig: string): Promise<string[]> {
  return buildWithConfig(`{ runtimeConfig: { public: ${publicConfig} } }`);
}

const safetyLines = (lines: string[]): string[] => lines.filter((line) => line.includes("[resux-safety]"));

describe("public runtimeConfig secret scan", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("warns about secrets nested at any depth", async () => {
    const messages = (await buildWithPublicConfig(
      `{ apiBase: "/api", api: { credentials: { password: "hunter2" } }, list: [{ endpoint: "https://user:pass@example.com/x" }] }`,
    )).join("\n");
    expect(messages).toContain('Unsafe key name "api.credentials.password"');
    expect(messages).toContain('public runtimeConfig key "list[0].endpoint"');
  }, 60000);

  it("stays quiet for safe config", async () => {
    const safe = await buildWithPublicConfig(`{ apiBase: "/api", site: { name: "Resux", links: ["/a", "/b"] } }`);
    expect(safetyLines(safe)).toEqual([]);
  }, 60000);

  it("stays quiet for an app that uses the resuxjs/ui module, whose published public.ui.tokens must not be flagged", async () => {
    const lines = await buildWithConfig(`{ modules: ["resuxjs/ui"] }`);
    expect(safetyLines(lines)).toEqual([]);
  }, 60000);

  it("does not flag ui.tokens when it is a plain object of design tokens", async () => {
    expect(safetyLines(await buildWithPublicConfig(`{ ui: { tokens: { colorBrand: "#112233" }, defaultStyles: true } }`))).toEqual([]);
  }, 60000);

  it("still flags the name tokens anywhere else", async () => {
    const messages = (await buildWithPublicConfig(`{ api: { tokens: { colorBrand: "#112233" } } }`)).join("\n");
    expect(messages).toContain('Unsafe key name "api.tokens"');
  }, 60000);

  it("still flags ui.tokens when it holds a string", async () => {
    const messages = (await buildWithPublicConfig(`{ ui: { tokens: "hunter2" } }`)).join("\n");
    expect(messages).toContain('Unsafe key name "ui.tokens"');
  }, 60000);

  it.each([
    ["a Map", "new Map()"],
    ["a Set", "new Set()"],
    ["a Date", "new Date(0)"],
    ["a class instance", "new (class Tokens {})()"],
  ])("still flags ui.tokens when it is %s, not a plain object", async (_label, expression) => {
    const messages = (await buildWithPublicConfig(`{ ui: { tokens: ${expression} } }`)).join("\n");
    expect(messages).toContain('Unsafe key name "ui.tokens"');
  }, 60000);

  it("still scans the children of ui.tokens by name", async () => {
    const messages = (await buildWithPublicConfig(`{ ui: { tokens: { apiKey: "hunter2" } } }`)).join("\n");
    expect(messages).toContain('Unsafe key name "ui.tokens.apiKey"');
  }, 60000);
});
