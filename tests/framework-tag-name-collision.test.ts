import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";

// An icon tag resolves to the icon renderer, and the renderer's fuzzy suffix fallback broke that. `<Icon>` matched any
// component whose name ends in "icon", so a page named Goodicon.vue was rendered where the icon belonged: silently,
// when that component drew something else, and as unbounded recursion when it drew an icon itself - every pass
// re-resolved `<Icon>` to the same component until the server ran out of heap and died mid-request.
//
// Both shapes are asserted here against a real build and a real server, because the failing case is a process death:
// an in-process fixture would take the test runner down with it instead of failing.

const SECRET = "resux-icon-collision-secret-0123456789abcdef";
// The build signs its Halal report with this, and the server refuses to serve a report it cannot authenticate.
process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = SECRET;
const closers: Array<() => Promise<void>> = [];

afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once("exit", () => { clearTimeout(timer); resolve(); });
  });
}

interface Fixture {
  origin: string;
  /** Everything the server wrote, so a failure can say what the process said before it died. */
  output: () => string;
}

/**
 * An app whose framework tags have an app component named `SiteResuxLink` to collide with, and nothing else unusual.
 * `pageTemplate` is the page that uses the framework tags, which is the only thing that varies between cases.
 */
async function startFixture(
  name: string,
  pageTemplate: string,
  collisionPage = "siteresuxlink",
  extraFiles: Record<string, string> = {},
  config = "export default defineResuxConfig({});\n",
): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-icon-collision-${name}-`));
  await mkdir(path.join(root, "pages"), { recursive: true });
  // The fixture installs the framework from this checkout, which is what makes the app's nitro.config.ts resolvable.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
  await writeFile(path.join(root, "resux.config.ts"), config);
  await writeFile(path.join(root, "pages", "index.vue"), pageTemplate);
  for (const [relative, contents] of Object.entries(extraFiles)) {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), contents);
  }
  // A page component is registered in the same components map the framework tags resolve against, and this name ends
  // in "ResuxLink", which is what the suffix fallback matched.
  await writeFile(
    path.join(root, "pages", `${collisionPage}.vue`),
    "<template><main><p>COLLIDING COMPONENT BODY</p></main></template>",
  );
  // The build is the CLI the deploy path runs, with the Halal secret set: a report it cannot authenticate is one the
  // server refuses to serve, and this fixture needs a server that starts.
  const built = spawnSync(process.execPath, [path.resolve(process.cwd(), "dist", "bin.js"), "build"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
  });
  if (built.status !== 0) throw new Error(`the fixture did not build:\n${built.stdout}\n${built.stderr}`.slice(-2000));

  const port = await freePort();
  // The server runs in its own process on purpose: the failing case here is a process death, and an in-process fixture
  // would take the test runner down with it instead of failing the assertion.
  const script = [
    'import { createServer } from "node:http";',
    'import { createResuxNodeHandler } from "resuxjs/node";',
    "const handler = createResuxNodeHandler({ appRoot: process.env.RESUX_APP_ROOT });",
    "const server = createServer((request, response) => handler(request, response));",
    'server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log("READY"));',
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      RESUX_APP_ROOT: root,
      NODE_ENV: "test",
      PORT: String(port),
      RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
  closers.push(async () => {
    child.kill("SIGKILL");
    await waitForExit(child);
    await rm(root, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`the server exited before it answered (code ${child.exitCode}):\n${output.slice(-2000)}`);
    }
    try {
      const response = await fetch(`${origin}/`, { signal: AbortSignal.timeout(20_000) });
      if (response.status) return { origin, output: () => output };
    } catch {
      // Not listening yet, or the request killed the process; the loop's exit check reports the second case.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the server never answered a request:\n${output.slice(-2000)}`);
}

describe("a framework tag with a colliding app component", () => {
  it("renders the link the page asked for, not the component named after it", async () => {
    const fixture = await startFixture(
      "link",
      `<template><main><ResuxLink href="/target">go</ResuxLink></main></template>`,
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, fixture.output().slice(-1000)).toBe(200);
    expect(html).toContain('href="/target"');
    expect(html).not.toContain("COLLIDING COMPONENT BODY");
    expect(html).not.toContain("must be rendered by renderTemplateNodesAsync");
  }, 180_000);

  it("renders an image tag the same way", async () => {
    const fixture = await startFixture(
      "img",
      `<template><main><ResuxImg src="/photo.png" alt="photo" /></main></template>`,
      "heroresuximg",
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, fixture.output().slice(-1000)).toBe(200);
    expect(html).not.toContain("COLLIDING COMPONENT BODY");
    expect(html).not.toContain("must be rendered by renderTemplateNodesAsync");
  }, 180_000);
});

describe("<component :is> and the client-block scan", () => {
  it("accepts a framework tag without an app component standing in for it", async () => {
    // No component in this app ends in "icon", so the fuzzy fallback has nothing to match and the framework tag has to
    // be valid on its own. Before this change it answered 500 Unknown component <Icon> in <component :is>.
    const fixture = await startFixture(
      "is-icon",
      `<template><main><component :is="'Icon'" name="hamburger" /><span>page body</span></main></template>`,
      "unrelated",
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).not.toContain("Unknown component");
    expect(html).toContain('data-icon-name="hamburger"');
  }, 180_000);

  it("does not map a framework tag to a colliding component in the client-block ids", async () => {
    const fixture = await startFixture(
      "block-ids",
      `<template><main><div v-if="true"><component :is="'Icon'" name="hamburger" /></div></main></template>`,
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).not.toContain('"Icon":"');
  }, 180_000);
});

describe("the collision in other shapes", () => {
  it("does not reach a colliding component nested inside another component", async () => {
    const fixture = await startFixture(
      "nested",
      `<template><main><Widget /><span>page body</span></main></template>`,
      "goodicon",
      {
        "components/Widget.vue": "<template><section><Icon name=\"hamburger\" /><span>widget</span></section></template>",
      },
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).toContain('data-icon-name="hamburger"');
    expect(html).not.toContain("COLLIDING COMPONENT BODY");
  }, 180_000);

  it("does not pick between two components that both end in the same tag", async () => {
    const fixture = await startFixture(
      "twins",
      `<template><main><Icon name="hamburger" /><span>page body</span></main></template>`,
      "lefticon",
      {
        "components/Righticon.vue": "<template><p>COLLIDING COMPONENT BODY</p></template>",
      },
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).toContain('data-icon-name="hamburger"');
    expect(html).not.toContain("COLLIDING COMPONENT BODY");
  }, 180_000);
});

describe("a renamed icon component", () => {
  const RENAMED = 'export default defineResuxConfig({ modules: [["resuxjs/icons", { component: "AppIcon" }]] });\n';

  it("is a framework tag for <component :is>, not a name that needs a component definition", async () => {
    // The module renames the icon component, so <AppIcon> renders as an icon; validation has to agree with that or the
    // same name is valid as a tag and unknown through :is.
    const fixture = await startFixture(
      "renamed-is",
      `<template><main><component :is="'AppIcon'" name="hamburger" /><span>page body</span></main></template>`,
      "unrelated",
      {},
      RENAMED,
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).not.toContain("Unknown component");
    expect(html).toContain('data-icon-name="hamburger"');
  }, 180_000);

  it("does not map the renamed tag to a colliding component in the client-block ids", async () => {
    const fixture = await startFixture(
      "renamed-block-ids",
      `<template><main><div v-if="true"><component :is="'AppIcon'" name="hamburger" /></div></main></template>`,
      "appicon",
      {},
      RENAMED,
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    expect(html).not.toContain('"AppIcon":"');
  }, 180_000);
});
