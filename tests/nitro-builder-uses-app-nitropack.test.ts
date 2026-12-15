import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// A project that installs the framework gets the framework's dependencies beside it, so it has its own `nitropack`. A
// build that registers module routes runs Nitro in-process, and it has to run the project's install: the app's Nitro
// config is loaded by that copy, and two installs of one package in a single build is what the cloudflare deployment
// fixture reported as
//   Cannot resolve "<framework>/node_modules/nitropack/dist/runtime//meta" from
//   "<app>/node_modules/nitropack/dist/core/index.mjs" and externals are not allowed!
// A strict installer need not expose the framework's dependency to the app root at all, and then the framework's own
// resolution is the only one there is. Both are covered here by building a real project through the built CLI.
//
// The stub is the app's copy and it says so when its build is called. A build that loads the framework's copy instead
// never prints that sentence.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

const STUB = [
  "export async function createNitro(config) {",
  "  return { options: { handlers: config.handlers }, close: async () => {} };",
  "}",
  "export async function prepare() {}",
  "export async function copyPublicAssets() {}",
  "export async function prerender() {}",
  "export async function build() {",
  '  throw new Error("probe nitropack stub was used");',
  "}",
  "",
].join("\n");

async function createFixture(options: { withOwnNitro: boolean }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-app-nitropack-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "modules"), { recursive: true });
  await mkdir(path.join(root, "handlers"), { recursive: true });

  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app-nitropack", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(
    path.join(root, "handlers", "probe.ts"),
    'export default function probe() {\n  return new Response("probe");\n}\n',
  );
  await writeFile(
    path.join(root, "modules", "probe.ts"),
    [
      'import path from "node:path";',
      "",
      "export default {",
      '  name: "probe",',
      "  setup(_options: unknown, resux: any) {",
      '    resux.hook("nitro:handlers", (payload: any) => {',
      '      payload.handlers.push({ route: "/probe.txt", handler: path.join(path.dirname(resux.buildDir), "handlers", "probe.ts") });',
      "    });",
      "  }",
      "};",
      "",
    ].join("\n"),
  );
  await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/probe.ts"] };\n');

  if (options.withOwnNitro) {
    await mkdir(path.join(root, "node_modules", "nitropack"), { recursive: true });
    await writeFile(
      path.join(root, "node_modules", "nitropack", "package.json"),
      JSON.stringify({
        name: "nitropack",
        version: "0.0.0-probe",
        type: "module",
        main: "./index.mjs",
        exports: { ".": "./index.mjs" },
      }),
    );
    await writeFile(path.join(root, "node_modules", "nitropack", "index.mjs"), STUB);
  }

  return root;
}

function runBuild(root: string): Promise<{ code: number | null; output: string }> {
  const bin = path.resolve("dist", "bin.js");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, "build"], {
      cwd: root,
      env: { ...process.env, NO_COLOR: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += String(chunk); });
    child.stderr.on("data", (chunk) => { output += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, output }));
  });
}

describe("the in-process Nitro builder", () => {
  it("runs the project's own nitropack when the project has one", async () => {
    const root = await createFixture({ withOwnNitro: true });
    const { output } = await runBuild(root);
    expect(output).toContain("probe nitropack stub was used");
  }, 180_000);

  it("falls back to the framework's nitropack when the app root cannot see one", async () => {
    const root = await createFixture({ withOwnNitro: false });
    const { output } = await runBuild(root);
    expect(output).not.toContain("probe nitropack stub was used");
    expect(output).not.toContain("Cannot find module 'nitropack'");
    expect(output).not.toContain("Cannot find package 'nitropack'");
    expect(output).toContain("Building Nitro output into");
  }, 180_000);
});
