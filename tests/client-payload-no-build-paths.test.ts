import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A page's inline payload is readable by every visitor in view-source. The client loads each plugin and route
// middleware by the URL in `src`, so a source path has no reader in the browser - and shipping one publishes the
// build machine's directory layout, home directory included, to everyone who loads the page.
//
// This is asserted on the document a real server sends rather than on the manifest object, because a payload field
// only reaches a visitor through that document. A test on the manifest would pass whether or not the field ships.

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

let origin = "";
let root = "";

beforeAll(async () => {
  root = path.join(os.tmpdir(), `resux-payload-paths-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await mkdir(path.join(root, "plugins"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "payload-paths", private: true, type: "module" }));
  await writeFile(
    path.join(root, "pages", "index.vue"),
    '<script setup>definePageMeta({ middleware: "auth", title: "Home" })</script><template><h1>Home</h1></template>',
  );
  await writeFile(path.join(root, "middleware", "auth.ts"), "export default defineResuxRouteMiddleware(() => {})");
  await writeFile(path.join(root, "middleware", "log.global.ts"), "export default defineResuxRouteMiddleware(() => {})");
  await writeFile(path.join(root, "plugins", "analytics.ts"), "export default defineResuxPlugin(() => {})");
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

async function servedHome(): Promise<string> {
  const response = await fetch(`${origin}/`);
  expect(response.status).toBe(200);
  return await response.text();
}

function payloadFrom(html: string): Record<string, any> {
  const match = /<script type="application\/json" id="__rx_payload"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  expect(match).not.toBeNull();
  return JSON.parse(match![1]);
}

// The suite's own idiom for comparing a path with text a build emits: fold the platform's separator, so the needle and
// the haystack are spelled the same way. Built with path.join against a document that carries forward slashes, an
// assertion can never match on Windows, and a guard that cannot fail reads as protection while checking nothing.
const slash = (value: string): string => value.split(path.sep).join("/");

/** A path as it appears inside a JSON string, which is how the payload carries it: on Windows, separators doubled. */
const asJsonString = (value: string): string => JSON.stringify(value).slice(1, -1);

/**
 * Whether the document ships this path. The payload is a JSON script block, so a Windows path arrives escaped -
 * `C:\\Users\\...` - and folding separators on the document alone turns that into `C://Users//...`, which a raw needle
 * never matches. Both spellings of the needle are tried, each folded the way the document is, so the guard covers the
 * form a real leak actually takes.
 */
function ships(html: string, needle: string): boolean {
  const haystack = slash(html);
  return [needle, asJsonString(needle)].some((form) => haystack.includes(slash(form)));
}

describe("the inline payload of a served page", () => {
  it("carries no build-machine path in the document", async () => {
    const html = await servedHome();
    // The payload has to be there for its absence of paths to mean anything: without this the assertion below would
    // pass on a page that shipped no payload at all.
    expect(html).toContain('id="__rx_payload"');
    const needles: Array<[string, string]> = [
      ["the app root", root],
      ["the app root as the filesystem reports it", await realpath(root)],
      ["a route middleware source", path.join(root, "middleware", "auth.ts")],
      ["a global middleware source", path.join(root, "middleware", "log.global.ts")],
      ["a plugin source", path.join(root, "plugins", "analytics.ts")],
    ];
    for (const [what, needle] of needles) {
      expect(ships(html, needle), `${what} reached the document`).toBe(false);
    }
  });

  it("the check itself fails for each path it guards", async () => {
    // A guard is only worth its line if it can fail. Each needle is put into a document and the same check has to say
    // so, which is what proves the five assertions above are looking rather than passing.
    const html = await servedHome();
    const needles = [
      root,
      await realpath(root),
      path.join(root, "middleware", "auth.ts"),
      path.join(root, "middleware", "log.global.ts"),
      path.join(root, "plugins", "analytics.ts"),
    ];
    for (const needle of needles) {
      expect(ships(html, needle), `${needle} is absent from the real document`).toBe(false);
      expect(ships(`${html}<!-- ${needle} -->`, needle), `${needle} is caught when it is present`).toBe(true);
      // The form a leak actually takes in a payload: a JSON string, where a Windows path arrives with doubled
      // separators. Without this the check would look fine and miss every real leak on Windows.
      expect(
        ships(`${html}<script type="application/json">"${asJsonString(needle)}"</script>`, needle),
        `${needle} is caught when a payload carries it as JSON`,
      ).toBe(true);
    }
  });

  it("catches a Windows path escaped inside a payload", () => {
    // The reviewer's case, spelled out so it runs on every platform: a JSON script block carrying a Windows path, and
    // the path as the test would build it there. Folding separators alone misses it; both spellings catch it.
    const windowsSource = "C:\\Users\\runner\\app\\middleware\\auth.ts";
    const document = `<script type="application/json" id="__rx_payload">${JSON.stringify({ middleware: [{ file: windowsSource }] })}</script>`;
    expect(document).toContain("C:\\\\Users");
    expect(ships(document, windowsSource), "the escaped path is caught").toBe(true);
  });

  it("still ships the middleware and plugin the client loads by URL", async () => {
    const payload = payloadFrom(await servedHome());
    const middleware: Array<Record<string, unknown>> = payload.middleware ?? [];
    expect(middleware.map((entry) => entry.name).sort()).toEqual(["auth", "log"]);
    for (const entry of middleware) {
      expect(entry).not.toHaveProperty("file");
      expect(String(entry.src)).toMatch(/^\/__resux\/.+middleware\/.+\.mjs$/);
    }
    const plugins: Array<Record<string, unknown>> = payload.plugins ?? [];
    expect(plugins).toHaveLength(1);
    expect(plugins[0]).not.toHaveProperty("file");
    expect(String(plugins[0].src)).toMatch(/^\/__resux\/.+plugins\/.+\.mjs$/);
  });
});
