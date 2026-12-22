import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// /__resux/health is the endpoint whose job is to say whether a deploy is healthy. It answered 500 with ENOENT on a
// deploy whose pages served fine, because it read .resux/manifest.json off the disk and that file is not always shipped.
// It now answers from the manifest the handler itself loads, which is the one every page request already depends on.

const SECRET = "resux-health-secret-0123456789abcdef";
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

describe("the health endpoint without the build manifest file", () => {
  it("answers 200 with the counts it knows", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-health-"));
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "health", private: true, type: "module" }));
    await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main><span>page body</span></main></template>");

    const built = spawnSync(process.execPath, [path.resolve(process.cwd(), "dist", "bin.js"), "build"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
    });
    expect(built.status, `${built.stdout}${built.stderr}`.slice(-2000)).toBe(0);
    // The deploy shape that broke it: the build directory is not part of the artifact.
    await rm(path.join(root, ".resux", "manifest.json"), { force: true });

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

    const url = `http://127.0.0.1:${port}/__resux/health`;
    const deadline = Date.now() + 30_000;
    let status = 0;
    let body = "";
    while (Date.now() < deadline) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        status = response.status;
        body = await response.text();
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    expect(status, `${body.slice(0, 300)} ${output.slice(-1000)}`).toBe(200);
    const parsed = JSON.parse(body) as { status?: string; counts?: { routes?: number } };
    expect(parsed.status).toBe("ok");
    expect(parsed.counts?.routes).toBe(1);
  }, 180_000);
});
