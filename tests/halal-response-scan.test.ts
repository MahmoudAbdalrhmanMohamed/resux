import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { createHalalResponseScanner } from "../src/halal-core/runtime/index.js";

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

describe("halal response scanner unit behavior", () => {
  it("allows clean content", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>fresh bread recipes</main>" });
    expect(verdict.outcome).toBe("allow");
    expect(verdict.decision?.status).toBe("allowed");
    expect(verdict.cached).toBe(false);
  });

  it("refuses blocked keyword content", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} });
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/deals", body: '{"offer":"online casino jackpot"}' });
    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.status).toBe("blocked");
    expect(verdict.decision?.categories).toContain("haram_business");
  });

  it("refuses review-required content", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: "<p>terrorism recruitment guide</p>" });
    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.status).toBe("review_required");
  });

  it("allows with warning when the policy downgrades a category to warn", async () => {
    const lines: string[] = [];
    const scanner = createHalalResponseScanner({
      appRoot: os.tmpdir(),
      policy: { halalAI: { categories: { gambling: "warn" } } },
      logger: (line) => lines.push(line),
    });
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/deals", body: '{"offer":"online casino jackpot"}' });
    expect(verdict.outcome).toBe("warn");
    expect(verdict.decision?.status).toBe("warning");
    expect(lines.some((line) => line.includes("allowed with warning"))).toBe(true);
  });

  it("caches verdicts by the content the decision reads, and refreshes recency", async () => {
    // This used to assert that the same body on two different routes was one cache entry, which is the fail-open: the
    // decision reads the route, so a body judged clean on one route was served as allowed on another whose path is what
    // the rules match. The key is the whole content now, so two routes are two entries, and the same request twice is
    // still one.
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} });
    const first = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>same page</main>" });
    const second = await scanner.scanResponse({ kind: "html", route: "/other", body: "<main>same page</main>" });
    const repeat = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>same page</main>" });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(false);
    expect(scanner.cacheSize()).toBe(2);
    expect(repeat.cached).toBe(true);
  });

  it("evicts the oldest entry when the cache is full", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {}, maxCacheEntries: 2 });
    await scanner.scanResponse({ kind: "text", route: "/a", body: "alpha" });
    await scanner.scanResponse({ kind: "text", route: "/b", body: "beta" });
    await scanner.scanResponse({ kind: "text", route: "/c", body: "gamma" });
    expect(scanner.cacheSize()).toBe(2);
    const again = await scanner.scanResponse({ kind: "text", route: "/a", body: "alpha" });
    expect(again.cached).toBe(false);
    const recent = await scanner.scanResponse({ kind: "text", route: "/c", body: "gamma" });
    expect(recent.cached).toBe(true);
  });

  it("does not evaluate anything when scanning is disabled", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {}, enabled: false });
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/deals", body: '{"offer":"online casino jackpot"}' });
    expect(verdict.outcome).toBe("allow");
    expect(verdict.decision).toBeNull();
    expect(scanner.cacheSize()).toBe(0);
  });

  it("stays off when the project policy sets halalAI.runtimeScan to false", async () => {
    const scanner = createHalalResponseScanner({
      appRoot: os.tmpdir(),
      policy: { halalAI: { runtimeScan: false } },
    });
    expect(await scanner.isEnabled()).toBe(false);
    const verdict = await scanner.scanResponse({ kind: "json", route: "/api/deals", body: '{"offer":"online casino jackpot"}' });
    expect(verdict.outcome).toBe("allow");
    expect(verdict.decision).toBeNull();
  });

  it("honors the project policy inspection limit", async () => {
    const scanner = createHalalResponseScanner({
      appRoot: os.tmpdir(),
      policy: { halalAI: { runtimeScanMaxCharacters: 100 } },
    });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: `<main>${"x".repeat(500)}</main>` });
    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.categories).toContain("runtime_content_truncated");
  });

  it("refuses bodies that exceed the inspection limit instead of passing them uninspected", async () => {
    const scanner = createHalalResponseScanner({
      appRoot: os.tmpdir(),
      policy: {},
      maxContentCharacters: 100,
    });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: `<main>${"x".repeat(500)}</main>` });
    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.status).toBe("review_required");
    expect(verdict.decision?.categories).toContain("runtime_content_truncated");
  });
});

describe("runtime response scanning through the node server", () => {
  async function scaffoldApp(name: string, halalConfig?: string): Promise<string> {
    const root = path.join(os.tmpdir(), `resux-runtime-scan-${name}-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "server", "api"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>welcome to the shop</main></template>");
    await writeFile(
      path.join(root, "pages", "echo.vue"),
      `<script setup>\nconst route = useRoute();\n</script>\n<template><main>{{ route.query.msg }}</main></template>`,
    );
    await writeFile(
      path.join(root, "server", "api", "clean.get.ts"),
      `export default defineEventHandler(() => ({ message: "fresh bread recipes" }));\n`,
    );
    // The flagged phrase is assembled at request time so the build-time
    // scanner never sees it; only runtime response scanning can catch it.
    await writeFile(
      path.join(root, "server", "api", "flagged.get.ts"),
      `export default defineEventHandler(() => ({ offer: ["on", "li", "ne", " ca", "si", "no", " ja", "ck", "pot"].join("") }));\n`,
    );
    // An ordinary body that is only large: for the projects that set a small scan limit, this is what a list endpoint
    // looks like, and two requests for it are the same body twice.
    await writeFile(
      path.join(root, "server", "api", "big.get.ts"),
      `export default defineEventHandler(() => ({ items: Array.from({ length: 40 }, (_, index) => \`item-\${index}\`) }));\n`,
    );
    if (halalConfig) {
      await writeFile(path.join(root, "resux.halal.config.ts"), halalConfig);
    }
    await buildProject(root);
    return root;
  }

  async function serve(root: string): Promise<string> {
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    return startServer((request, response) => {
      nodeHandler(request, response);
    });
  }

  it("serves clean pages and handler results unchanged", async () => {
    const root = await scaffoldApp("clean");
    const origin = await serve(root);

    const page = await fetch(`${origin}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("welcome to the shop");

    const api = await fetch(`${origin}/api/clean`);
    expect(api.status).toBe(200);
    expect(await api.json()).toEqual({ message: "fresh bread recipes" });
  });

  it("withholds a handler result whose runtime data matches blocked patterns", async () => {
    const root = await scaffoldApp("blocked");
    const origin = await serve(root);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/flagged`);
    expect(response.status).toBe(451);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({
      error: "content_withheld",
      message: "This response was withheld because it did not pass the Resux halal compliance check.",
    });
    expect(body).not.toContain("sino");
    expect(warnSpy.mock.calls.some((call) => String(call[0]).includes("withheld"))).toBe(true);
    warnSpy.mockRestore();
  });

  it("answers a cached refusal with the reason the first request gave", async () => {
    // The verdict cache keeps the decision, not the refusal attached to it, so a refusal built only on the deciding path
    // left the second request for the same body answering the generic "withheld by the Resux halal compliance check"
    // while the first named the size and the limit. Two requests for one body, and the second says what the first said.
    const root = await scaffoldApp("cached-limit", `export default { halalAI: { runtimeScanMaxCharacters: 100 } };`);
    const origin = await serve(root);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = await fetch(`${origin}/api/big`);
    const second = await fetch(`${origin}/api/big`);
    expect(first.status).toBe(451);
    expect(second.status).toBe(451);
    const firstBody = await first.json() as { error: string; message: string };
    const secondBody = await second.json() as { error: string; message: string };
    expect(firstBody.error).toBe("content_too_large_to_scan");
    expect(firstBody.message).toContain("over the 100-character limit");
    expect(secondBody).toEqual(firstBody);
    vi.restoreAllMocks();
  });

  it("withholds a rendered page when runtime data brings blocked text into the HTML", async () => {
    const root = await scaffoldApp("page");
    const origin = await serve(root);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/echo?msg=casino`);
    expect(response.status).toBe(451);
    expect(response.headers.get("content-type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("Content unavailable");
    expect(body).not.toContain("casino");
    vi.restoreAllMocks();
  });

  it("serves the same page when the runtime data is clean", async () => {
    const root = await scaffoldApp("echoclean");
    const origin = await serve(root);

    const response = await fetch(`${origin}/echo?msg=bread`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("bread");
  });

  // The build loaded a good config; the runtime then finds one it cannot load. Going around the build is the only way
  // to reach this, which is why the build refuses the same situation (tests/halal-config-fail-closed.test.ts).
  async function breakConfigAfterBuild(root: string): Promise<void> {
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['export default { projectName: "Broken" };', 'throw new Error("config exploded at import");', ""].join("\n"),
    );
  }

  it("refuses a rendered page with a halal_config_error 451 when the runtime config cannot load", async () => {
    const root = await scaffoldApp("cfg-page");
    await breakConfigAfterBuild(root);
    const origin = await serve(root);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(451);
    expect(response.headers.get("content-type")).toContain("text/html");
    const body = await response.text();
    expect(body).toContain("Content unavailable");
    expect(body).not.toContain("welcome to the shop");
    vi.restoreAllMocks();
  });

  it("refuses a server-handler response with a 451 when the runtime config cannot load", async () => {
    const root = await scaffoldApp("cfg-api");
    await breakConfigAfterBuild(root);
    const origin = await serve(root);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/clean`);
    expect(response.status).toBe(451);
    // Withheld because the policy could not be loaded, which is what the body now says: the content was never judged.
    expect(await response.json()).toMatchObject({ error: "halal_config_error" });
    vi.restoreAllMocks();
  });

  it("with a clean config still serves clean content and refuses flagged content, so the refusal is not blanket", async () => {
    const root = await scaffoldApp("cfg-clean");
    await writeFile(path.join(root, "resux.config.ts"), 'export default { projectName: "Fine" };\n');
    const origin = await serve(root);

    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await fetch(`${origin}/api/clean`)).status).toBe(200);
    expect((await fetch(`${origin}/api/flagged`)).status).toBe(451);
    vi.restoreAllMocks();
  });

  it("refuses to build a project that tries to turn runtime scanning off", async () => {
    // The switch promised a bypass and, in a deployment, never took effect. It is rejected at config load now, which
    // is the first thing a project that sets it meets: the build stops, naming the key and what the scan is for, so
    // there is no server to serve a quietly unscanned response from.
    await expect(scaffoldApp("disabled", `export default { halalAI: { runtimeScan: false } };`)).rejects.toThrow(
      /"halalAI\.runtimeScan" cannot be set to false/,
    );
  }, 60_000);

  it("serves flagged content with a warning when the policy downgrades the category", async () => {
    const root = await scaffoldApp("warnonly", `export default { halalAI: { categories: { gambling: "warn" } } };`);
    const origin = await serve(root);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/flagged`);
    expect(response.status).toBe(200);
    expect(warnSpy.mock.calls.some((call) => String(call[0]).includes("allowed with warning"))).toBe(true);
    warnSpy.mockRestore();
  });
});

describe("halal response scanner policy cache", () => {
  // Same rule as the request scanner: a config load failure must not be cached for the scanner's life, or a project
  // whose config was broken and then fixed keeps refusing every response until the process restarts.
  it("loads the policy again after a broken config is fixed", async () => {
    const root = path.join(os.tmpdir(), `resux-response-policy-reset-${Date.now()}`);
    await mkdir(root, { recursive: true });
    const configPath = path.join(root, "resux.config.ts");
    await writeFile(
      configPath,
      ['export default { projectName: "Broken" };', 'throw new Error("config exploded at import");', ""].join("\n"),
    );

    const scanner = createHalalResponseScanner({ appRoot: root });
    // The policy is unknown, so the response is refused as halal_config_error, and nothing about the refusal is cached.
    const broken = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>fresh bread</main>" });
    expect(broken.outcome).toBe("refuse");
    expect(broken.reason).toBe("halal_config_error");
    expect(broken.decision).toBeNull();
    expect(scanner.cacheSize()).toBe(0);

    await writeFile(configPath, 'export default { projectName: "Fixed" };\n');

    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>fresh bread</main>" });
    expect(verdict.outcome).toBe("allow");
    expect(verdict.decision?.status).toBe("allowed");
    expect(verdict.reason).toBeUndefined();
  });
});
