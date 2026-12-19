import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatServerUrl, resolveSecurityHeaders, runResuxCli } from "../src/cli.ts";

// Four flags that reach a production server had no evidence: --security-headers, --no-security-headers, --https and
// --port/-p. Each rule is decided before a listener exists, so it is tested there: which runs serve the default security
// headers, what address the banner advertises, and whether the port flag is read and validated at all.

const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("the default security headers", () => {
  it("are served by every production command and not by dev", () => {
    for (const command of ["preview", "start", "build", "prepare", "compile"]) {
      expect(resolveSecurityHeaders(command, undefined), `${command} serves them by default`).toBe(true);
    }
    expect(resolveSecurityHeaders("dev", undefined)).toBe(false);
  });

  it("follow the flags when they are given, whichever command runs", () => {
    expect(resolveSecurityHeaders("dev", true)).toBe(true);
    expect(resolveSecurityHeaders("preview", false)).toBe(false);
    expect(resolveSecurityHeaders("start", false)).toBe(false);
  });
});

describe("the address the server advertises", () => {
  it("is http on localhost unless the https flag or a host says otherwise", () => {
    expect(formatServerUrl({ port: 3000 })).toBe("http://localhost:3000");
    expect(formatServerUrl({ port: 3000, host: "0.0.0.0" })).toBe("http://0.0.0.0:3000");
    expect(formatServerUrl({ port: 3000, https: true })).toBe("https://localhost:3000");
    expect(formatServerUrl({ port: 3000, https: true, host: "app.internal" })).toBe("https://app.internal:3000");
  });
});

describe("--port and -p", () => {
  async function project(): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-port-flag-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "port-flag", private: true, type: "module", dependencies: { resuxjs: "1.14.1" } }, null, 2)}\n`,
      "utf8",
    );
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n", "utf8");
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
    return root;
  }

  async function run(args: string[]): Promise<{ log: string; error: string; code: number }> {
    const log: string[] = [];
    const error: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => log.push(values.map(String).join(" ")));
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => error.push(values.map(String).join(" ")));
    try {
      await runResuxCli(args);
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
    return { log: log.join("\n"), error: error.join("\n"), code: process.exitCode ?? 0 };
  }

  it("accepts a port in all three forms the help names, and refuses one that is not a port", async () => {
    const root = await project();

    for (const args of [["--port", "8080"], ["-p", "8080"], ["--port=8080"]]) {
      const result = await run(["check", root, ...args]);
      expect(result.error, `${args.join(" ")} is accepted`).not.toContain("PORT must be");
      expect(result.code).toBe(0);
    }

    const refused = await run(["check", root, "--port", "eighty"]);
    expect(refused.error).toContain("PORT must be an integer from 1 to 65535");
    expect(refused.code).toBe(1);
  }, 60_000);
});
