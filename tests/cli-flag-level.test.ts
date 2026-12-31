import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanAiDelivery } from "../src/geo/delivery.js";

// Four flags were documented in the help text and exercised nowhere: --https, --json, --ai-delivery and --version. Each
// of these runs the built binary the way a person does, from a shell, and reads what it prints, so a flag that stops
// doing what its line says fails here rather than in someone's terminal.

const bin = path.resolve("dist", "bin.js");
const repoRoot = path.resolve(".");
const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8")) as { version: string };
const roots: string[] = [];

beforeAll(() => {
  // The tests run the binary this repository built, not the source.
  const exists = spawnSync(process.execPath, [bin, "--version"], { encoding: "utf8" });
  if (exists.status !== 0) {
    throw new Error(`dist/bin.js did not run: ${exists.stderr ?? ""}${exists.stdout ?? ""}`);
  }
});

afterAll(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function runCli(args: string[], options: { cwd: string }): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: options.cwd, encoding: "utf8", timeout: 180_000, env: { ...process.env, NO_COLOR: "1" } });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** A one-page app that resolves resuxjs to this checkout, the way an installed package would. */
async function tinyApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-cli-flag-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "cli-flag", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    "<template><main><h1>A page a crawler can read</h1></main></template>\n",
    "utf8",
  );
  return root;
}

describe("the CLI flags the help text documents", () => {
  it("--version and -v print the version the package carries", async () => {
    const root = await tinyApp();
    for (const flag of ["--version", "-v"]) {
      const { status, stdout } = runCli([flag], { cwd: root });
      expect(status, `${flag} exit status`).toBe(0);
      expect(stdout.trim(), `${flag} output`).toBe(pkg.version);
    }
  });

  it("--json makes inspect print JSON and nothing else", async () => {
    const root = await tinyApp();
    const { status, stdout, stderr } = runCli(["inspect", "routes", "--json"], { cwd: root });
    expect(status, `inspect --json exited ${status}: ${stderr}`).toBe(0);
    expect(() => JSON.parse(stdout), `inspect routes --json printed something that is not JSON:\n${stdout.slice(0, 400)}`).not.toThrow();
  });

  it("--json makes check print JSON", async () => {
    const root = await tinyApp();
    const { stdout, stderr } = runCli(["check", "--json"], { cwd: root });
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      throw new Error(`check --json printed something that is not JSON:\n${stdout.slice(0, 400)}\nstderr: ${stderr.slice(0, 200)}`);
    }
    expect(typeof parsed.ok, "check --json carries an ok field").toBe("boolean");
  });

  it("--ai-delivery with check reports the pages a build rendered to HTML", async () => {
    const root = await tinyApp();
    // A prerendered build: the flag's promise is about built HTML, and only a target that writes HTML has any.
    await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ deploy: { target: "static" } });\n', "utf8");
    const build = spawnSync(process.execPath, [bin, "build"], {
      cwd: root,
      encoding: "utf8",
      timeout: 180_000,
      env: { ...process.env, NO_COLOR: "1", RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
    });
    expect(build.status, `build failed: ${(build.stderr ?? "").slice(-400)}`).toBe(0);

    const human = runCli(["check", "--ai-delivery"], { cwd: root });
    expect(human.stdout, "the report has an AI delivery section").toContain("AI delivery");
    expect(human.stdout, "the table has a row for the page").toMatch(/^\/\s+\d+\s+\d+/m);
    expect(human.stdout, "it says the page carries text").toContain("carry text in their HTML");

    const asJson = JSON.parse(runCli(["check", "--ai-delivery", "--json"], { cwd: root }).stdout) as {
      aiDelivery?: { rows?: Array<{ route: string; words: number }> };
    };
    const rows = asJson.aiDelivery?.rows ?? [];
    expect(rows.map((row) => row.route), "the JSON carries the built route").toContain("/");
    expect(rows[0]?.words, "the row counts the words a crawler receives").toBeGreaterThan(0);
  }, 180_000);

  it("--ai-delivery says there is nothing to check when the build rendered no HTML", async () => {
    const root = await tinyApp();
    const build = runCli(["build"], { cwd: root });
    expect(build.status, `build failed: ${build.stderr.slice(-400)}`).toBe(0);

    // The default target renders per request, so there is no build-time HTML: the report has to say that rather than
    // read as "the pages are empty". The JSON has to say the same thing, or a consumer cannot tell the two apart.
    const { stdout } = runCli(["check", "--ai-delivery"], { cwd: root });
    expect(stdout).toContain("AI delivery");
    const humanReason = stdout.split("\n").map((line) => line.trim()).find((line) => line.startsWith("[resux:geo] ")) ?? "";
    expect(humanReason, "the human report explains why there is nothing to check").not.toBe("");

    const asJson = JSON.parse(runCli(["check", "--ai-delivery", "--json"], { cwd: root }).stdout) as {
      aiDelivery?: { rows?: unknown[]; reason?: string };
    };
    expect(asJson.aiDelivery?.rows, "there is nothing to list").toEqual([]);
    expect(asJson.aiDelivery?.reason, "the JSON carries the reason, and it is the sentence the human report prints")
      .toBe(humanReason.replace("[resux:geo] ", ""));
  }, 180_000);

  it("--ai-delivery --json distinguishes an empty build from a build with no pages", async () => {
    // A prerendered build that genuinely rendered nothing: the output directory exists, and holds no HTML.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-cli-flag-nopages-"));
    roots.push(root);
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "cli-flag-nopages", type: "module" }));
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
    await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ deploy: { target: "static" } });\n', "utf8");
    const build = spawnSync(process.execPath, [bin, "build"], {
      cwd: root,
      encoding: "utf8",
      timeout: 180_000,
      env: { ...process.env, NO_COLOR: "1", RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
    });
    expect(build.status, `build failed: ${(build.stderr ?? "").slice(-400)}`).toBe(0);

    const asJson = JSON.parse(runCli(["check", "--ai-delivery", "--json"], { cwd: root }).stdout) as {
      aiDelivery?: { rows?: unknown[]; reason?: string };
    };
    expect(asJson.aiDelivery?.rows).toEqual([]);
    expect(asJson.aiDelivery?.reason, "the reason names the cause").toContain("the build rendered no pages");
  }, 180_000);

  it("--https prints an https URL while the server listens on http", async () => {
    const root = await tinyApp();
    const build = runCli(["build"], { cwd: root });
    expect(build.status, `build failed: ${build.stderr.slice(-400)}`).toBe(0);

    const port = 5200 + Math.floor(Math.random() * 300);
    const child = spawn(process.execPath, [bin, "preview", "--https", "--port", String(port), "--host", "127.0.0.1"], {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output: string[] = [];
    const ready = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 60_000);
      const onData = (chunk: Buffer) => {
        output.push(String(chunk));
        if (/server running at/i.test(output.join(""))) {
          clearTimeout(timer);
          resolve(true);
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("exit", () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    try {
      expect(await ready, `preview did not start:\n${output.join("").slice(0, 600)}`).toBe(true);
      const printed = output.join("");
      expect(printed, "the URL it advertises is https").toMatch(/server running at https:\/\/\S+/);
      expect(printed, "it says the transport stays HTTP").toContain("uses HTTP local server transport");

      const response = await fetch(`http://127.0.0.1:${port}/`);
      expect(response.status, "the server answers over plain HTTP").toBe(200);
    } finally {
      child.kill();
      await new Promise((resolve) => child.once("exit", resolve));
    }
  }, 180_000);
});

describe("the AI delivery report's reason", () => {
  it("is carried only by a report with no rows", async () => {
    // The property that would rot silently: a reason on a report that has rows is a sentence about nothing, and a
    // consumer would start reading it.
    const dir = await mkdtemp(path.join(os.tmpdir(), "resux-ai-delivery-rows-"));
    roots.push(dir);
    await writeFile(path.join(dir, "index.html"), "<html><body><main>Hello crawler</main></body></html>", "utf8");
    const report = await scanAiDelivery(dir);
    expect(report.rows.length).toBeGreaterThan(0);
    expect(report.reason, "a report with rows carries no reason").toBeUndefined();
  });
});

describe("the AI delivery report on a target that never writes HTML", () => {
  it("says the target renders per request rather than that the pages are empty", async () => {
    // No build output at all: what a per-request target leaves behind. The scan has to say that, and the JSON and the
    // human sentence come from the same string.
    // Named the way the product names it: relative to the root the scan is given, with forward slashes. Comparing
    // against the temp path itself is what failed on Windows, where path.join builds a backslash string the product
    // deliberately does not print.
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-ai-delivery-root-"));
    roots.push(root);
    const missing = path.join(root, ".output", "public");
    const report = await scanAiDelivery(missing, root);
    expect(report.rows).toEqual([]);
    expect(report.reason).toContain("renders per request");
    expect(report.reason).toContain(".output/public");
    expect(report.reason, "the sentence names the project's directory, not the machine's").not.toContain(root);
  });
});
