import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runCreateResux } from "../src/create.js";
import { buildProject } from "../src/compiler/index.js";
import { createResuxNodeHandler } from "../src/cli.js";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// A fresh `create-resuxjs` app is the framework's own advertisement, and the README promises that a server-rendered
// page ships no client JavaScript until the page has client work. The default template broke that promise twice, and
// neither break was visible in a runtime unit test: the runtime was right both times and the template was wrong. So
// this test scaffolds the real default app, builds it, serves it and reads the HTML the browser gets before any
// interaction.

const closers: Array<() => Promise<void>> = [];
const roots: string[] = [];

afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

async function scaffold(name: string, template?: string): Promise<string> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), `resux-${name}-`));
  roots.push(tempRoot);
  const cwd = process.cwd();
  process.chdir(tempRoot);
  try {
    await runCreateResux(template ? [name, "--template", template, "--yes", "--no-install"] : [name, "--yes", "--no-install"]);
  } finally {
    process.chdir(cwd);
  }
  return path.join(tempRoot, name);
}

async function scaffoldAndServe(name: string, template?: string): Promise<{ html: string; origin: string }> {
  const root = await scaffold(name, template);
  // The built server imports its island chunks at request time, and those name vue through the framework's subpaths,
  // so the app root needs the framework the way an install gives it one. Nothing is installed here.
  await linkFrameworkIntoAppRoot(root);
  await buildProject(root, path.join(root, ".resux"));
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  const origin = await startServer((request, response) => nodeHandler(request, response));
  const html = await (await fetch(`${origin}/`)).text();
  return { html, origin };
}

describe("the default template's served page", () => {
  it("ships no client runtime before any interaction", async () => {
    const { html, origin } = await scaffoldAndServe("resume-first-app");

    // Nothing in the document points the browser at the runtime: no eager module script, no preload. The URL itself
    // is in the resume boot data below, which is what the bootstrap imports on the first interaction.
    expect(html).not.toMatch(/<(?:script|link)\b[^>]*(?:src|href)="\/__resux\/runtime(?:-client\.mjs|\/runtime-client\.[0-9a-f]{10}\.mjs)"/);
    expect(html).not.toMatch(/<link\b[^>]*\/__resux\/runtime\//);
    expect(html).not.toContain('src="/__resux/runtime-client.mjs"');

    // The page is not script-free - it has a resumable handler and a deferred island - so it carries the inline
    // resume bootstrap instead of the module. Both flags have to agree with the template: deferred islands on,
    // deferred enhancements off.
    expect(html).toContain('id="__rxb"');
    const boot = JSON.parse(html.match(/id="__rxb"[^>]*>([^<]*)</)![1]) as { e: string[]; r: string; d: boolean; v: boolean };
    expect(boot.e).toContain("click");
    expect(boot.d).toBe(false);
    expect(boot.v).toBe(true);

    // The island is still server-rendered and still demonstrates itself: its markup is in the HTML, and its trigger
    // waits for the island to be scrolled into view instead of mounting at page load.
    expect(html).toContain('data-rx-vue-island="CounterIsland"');
    expect(html).toContain('data-rx-vue-trigger="visible"');
    expect(html).toContain("Vue count: 0");

    // The deferred path still works: the runtime the bootstrap imports on the first interaction is served.
    const runtime = await fetch(`${origin}${boot.r}`);
    expect(runtime.status).toBe(200);
  }, 180000);
});

// The sentence in the README names a cause: `full` ships two client plugins, and a client plugin forces the runtime at
// load on every page. A cause is worth pinning only if a test can tell the templates apart, so the lazy templates are
// driven through a real build and a real served page, and `full` - which cannot be built here without tailwindcss
// installed - is pinned on the fact the sentence names rather than skipped in silence.
describe("which templates stay lazy", () => {
  for (const template of ["default", "minimal"]) {
    it(`ships no client runtime before interaction for the ${template} template`, async () => {
      const { html } = await scaffoldAndServe(`lazy-${template}`, template);
      expect(html).not.toMatch(/<(?:script|link)\b[^>]*(?:src|href)="\/__resux\/runtime/);
      expect(html).toContain('id="__rxb"');
    }, 180000);
  }

  it("makes the full template eager through its two client plugins, which is what the README says", async () => {
    const root = await scaffold("full-app", "full");
    // Both plugins exist in a fresh full app, and a client plugin is code that runs when the app starts in the browser,
    // so the runtime is fetched at load. That is the rule the neighbouring paragraph states and the reason the sentence
    // points at the plugins rather than at the island, whose trigger is visible.
    await expect(stat(path.join(root, "plugins", "client-only.client.ts"))).resolves.toBeTruthy();
    await expect(stat(path.join(root, "plugins", "package-enhancements.client.ts"))).resolves.toBeTruthy();
    const page = await readFile(path.join(root, "pages", "index.vue"), "utf8");
    expect(page).toContain('trigger="visible"');
  }, 180000);
});
