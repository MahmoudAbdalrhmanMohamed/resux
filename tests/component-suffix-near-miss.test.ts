import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// A tag used to resolve to any component whose name ended with it, so `<Header>` rendered components/SiteHeader.vue. The
// rule is gone, and the failure it leaves behind has to be loud and useful: a 500 naming the tag, the component the tag
// was the end of, and the boundary a Vue component needs. Two clauses, because they answer two readers - the typo and
// the Vue author - and either one alone sends the other looking in the wrong place.

const SECRET = "resux-suffix-secret-0123456789abcdef";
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

describe("a tag that is only the end of a component's name", () => {
  it("does not resolve, and the message carries both the suggestion and the boundary", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-suffix-"));
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "components"), { recursive: true });
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "suffix", private: true, type: "module" }));
    await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
    await writeFile(
      path.join(root, "components", "SiteHeader.vue"),
      "<template><header><span>SITE HEADER COMPONENT</span></header></template>",
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      "<template><main><Header /><span>page body</span></main></template>",
    );

    const built = spawnSync(process.execPath, [path.resolve(process.cwd(), "dist", "bin.js"), "build"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
    });
    expect(built.status, `${built.stdout}${built.stderr}`.slice(-2000)).toBe(0);

    const port = await freePort();
    const script = [
      'import { createServer } from "node:http";',
      'import { createResuxNodeHandler } from "resuxjs/node";',
      "const handler = createResuxNodeHandler({ appRoot: process.env.RESUX_APP_ROOT });",
      "const server = createServer((request, response) => handler(request, response));",
      'server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log("READY"));',
    ].join("\n");
    const child: ChildProcess = spawn(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, RESUX_APP_ROOT: root, PORT: String(port), NODE_ENV: "test", RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    closers.push(async () => {
      child.kill("SIGKILL");
      await rm(root, { recursive: true, force: true });
    });

    const deadline = Date.now() + 30_000;
    let status = 0;
    let body = "";
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(15_000) });
        status = response.status;
        body = await response.text();
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    expect(status, body.slice(0, 300)).toBe(500);
    // The response in production is the generic error page; the message is in the server log, which is where an operator
    // reads a 500.
    expect(output).toContain("Unknown component <Header>");
    expect(output).toContain("Did you mean SiteHeader?");
    expect(output).toContain("renders inside a <VueIsland>");
    // The point of the loud failure: nothing that merely ends in the tag was rendered instead.
    expect(body).not.toContain("SITE HEADER COMPONENT");
  }, 180_000);
});
