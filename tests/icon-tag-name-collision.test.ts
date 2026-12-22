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
 * An app whose `<Icon>` has a component named `Goodicon` to collide with, and nothing else unusual.
 * `goodiconTemplate` is what that component renders, which is the only difference between the two cases.
 */
async function startFixture(name: string, goodiconTemplate: string): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-icon-collision-${name}-`));
  await mkdir(path.join(root, "pages"), { recursive: true });
  // The fixture installs the framework from this checkout, which is what makes the app's nitro.config.ts resolvable.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><Icon name="hamburger" /><span>page body</span></main></template>`,
  );
  await writeFile(path.join(root, "pages", "goodicon.vue"), goodiconTemplate);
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

function assertIconRendered(html: string): void {
  expect(html).toContain('data-icon-name="hamburger"');
  expect(html).toContain("<svg");
  expect(html).not.toContain("GOODICON COMPONENT BODY");
}

describe("a component whose name ends in Icon", () => {
  it("does not take the place of an <Icon> that draws something else", async () => {
    const fixture = await startFixture("plain", "<template><main><p>GOODICON COMPONENT BODY</p></main></template>");
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, html.slice(0, 400)).toBe(200);
    assertIconRendered(html);
  }, 180_000);

  it("does not recurse when that component draws an icon itself", async () => {
    const fixture = await startFixture(
      "recursive",
      `<template><main><Icon name="check" /><p>GOODICON COMPONENT BODY</p></main></template>`,
    );
    const response = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    const html = await response.text();
    expect(response.status, fixture.output().slice(-1000)).toBe(200);
    assertIconRendered(html);
    // The process that answered is still the process that answers the next request.
    const again = await fetch(`${fixture.origin}/`, { signal: AbortSignal.timeout(20_000) });
    expect(again.status).toBe(200);
  }, 180_000);
});
