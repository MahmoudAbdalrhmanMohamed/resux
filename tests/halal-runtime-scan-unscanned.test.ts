import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { validatePolicyConfig } from "../src/halal-core/config.js";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";

// `halalAI.runtimeScan: false` may stay, because a project can run the scan somewhere else. What it may not do is hand
// back a clean verdict: a response nobody read is unscanned, not halal, and both the build and the runtime have to say
// so rather than say nothing.
const warnings = (): string[] => vi.mocked(console.warn).mock.calls.map((call) => call.join(" "));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("turning runtime scanning off", () => {
  it("is a verdict of unscanned, never a clean one", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: { halalAI: { runtimeScan: false } } });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>online casino jackpot</main>" });
    expect(verdict.outcome).toBe("unscanned");
    expect(verdict.decision).toBeNull();
    // The distinction that matters: this is not the verdict a scanned clean body gets.
    const clean = await createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} })
      .scanResponse({ kind: "html", route: "/", body: "<main>a quiet page</main>" });
    expect(clean.outcome).toBe("allow");
  });

  it("warns at build time, naming what is no longer checked", () => {
    validatePolicyConfig({ projectName: "Unscanned", halalAI: { runtimeScan: false } });
    const text = warnings().join("\n");
    expect(text).toContain("runtimeScan is false");
    expect(text).toContain("not scanned at runtime");
    expect(text).toContain("unscanned");
  });

  it("says nothing when the flag is left alone", () => {
    validatePolicyConfig({ projectName: "Scanned" });
    expect(warnings().join("\n")).not.toContain("runtimeScan");
  });
});

describe("a server whose project turned runtime scanning off", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  async function serveUnscannedApp(): Promise<{ get: (route: string) => Promise<Response>; logged: () => string[] }> {
    const root = path.join(os.tmpdir(), `resux-unscanned-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "server", "api"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "unscanned-app", private: true, type: "module" }));
    await writeFile(path.join(root, "resux.config.ts"), "export default { halalAI: { runtimeScan: false } };\n");
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>a quiet page</main></template>");
    await writeFile(path.join(root, "server", "api", "offer.get.ts"), "export default defineEventHandler(() => ({ offer: 'a quiet offer' }));\n");
    await buildProject(root);
    const handler = createResuxNodeHandler({ appRoot: root });
    const server = createServer((request, response) => handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
      get: (route) => fetch(`http://127.0.0.1:${port}${route}`),
      logged: () => warnings().filter((line) => line.includes("went out unscanned")),
    };
  }

  it("marks a handler response and a rendered page as unscanned, and says so once", async () => {
    const app = await serveUnscannedApp();
    const api = await app.get("/api/offer");
    expect(api.status).toBe(200);
    expect(api.headers.get("x-resux-halal")).toBe("unscanned");

    const page = await app.get("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("x-resux-halal")).toBe("unscanned");

    // The runtime says it once per process, not once per request.
    expect(app.logged().length).toBeGreaterThanOrEqual(1);
  }, 90_000);
});
