import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const binFile = path.resolve(__dirname, "../dist/bin.js");

// Run the built CLI in its own process, like a real `resux prepare`. Inside vitest the compiled config module is cached
// across runs, which would hide the stale-config case this file covers.
async function runResuxCli(args: string[]): Promise<void> {
  await execFileAsync(process.execPath, [binFile, ...args], { timeout: 60_000 });
}

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createProject(target: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-static-prerender-"));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "layouts"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "pages", "about.vue"), "<template><main>About</main></template>\n", "utf8");
  await writeFile(path.join(root, "layouts", "default.vue"), "<template><div><slot /></div></template>\n", "utf8");
  await setTarget(root, target);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "static-prerender-test", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

async function setTarget(root: string, target: string): Promise<void> {
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ deploy: { target: "${target}" } })\n`,
    "utf8",
  );
}

const readNitroConfig = (root: string): Promise<string> => readFile(path.join(root, "nitro.config.ts"), "utf8");

describe("the routes a static build generated are taken back when the target changes", () => {
  it("records what it generated, and removes exactly that on the next non-static build", async () => {
    const root = await createProject("static");
    await runResuxCli(["prepare", root]);
    const generated = await readNitroConfig(root);
    expect(generated).toContain("// resux:generated-prerender");
    expect(generated).toContain('"/about"');

    await setTarget(root, "node");
    await runResuxCli(["prepare", root]);
    const config = await readNitroConfig(root);
    expect(config).not.toContain("resux:generated-prerender");
    expect(config).toContain("crawlLinks: false");
    expect(config).not.toContain('"/about"');
    expect(config).not.toContain('"/__resux/route/payloads/about.json"');
  });

  it("keeps a route the project added by hand", async () => {
    const root = await createProject("static");
    await runResuxCli(["prepare", root]);
    const withGenerated = await readNitroConfig(root);
    await writeFile(
      path.join(root, "nitro.config.ts"),
      withGenerated.replace(/routes\s*:\s*\[/, 'routes: [\n  "/contact",'),
      "utf8",
    );

    await setTarget(root, "node");
    await runResuxCli(["prepare", root]);
    const config = await readNitroConfig(root);
    expect(config).toContain('"/contact"');
    expect(config).not.toContain('"/about"');
  });

  it("leaves a prerender block it never wrote alone", async () => {
    const root = await createProject("node");
    const handWritten = `import { defineNitroConfig } from "resuxjs/nitro-config";\n\nexport default defineNitroConfig({\n  prerender: {\n    crawlLinks: false,\n    routes: ["/contact"]\n  }\n});\n`;
    await writeFile(path.join(root, "nitro.config.ts"), handWritten, "utf8");
    await runResuxCli(["prepare", root]);
    // prepare writes the framework's own handlers into the file, which is not this test's subject: the prerender block
    // is, and a file the framework never generated routes into keeps it exactly as written.
    const config = await readNitroConfig(root);
    expect(config).toContain('prerender: {\n    crawlLinks: false,\n    routes: ["/contact"]\n  }');
    expect(config).not.toContain("resux:generated-prerender");
  });
});

describe("prerender block of nitro.config.ts follows the current deploy target", () => {
  it("lists pages for the static target on the first prepare after switching to it", async () => {
    const root = await createProject("node");
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain("crawlLinks: false");

    await setTarget(root, "static");
    await runResuxCli(["prepare", root]);
    const config = await readNitroConfig(root);
    expect(config).toContain("crawlLinks: true");
    expect(config).toContain('"/about"');
  });

  it("does not apply the previous build's static target after switching away from it", async () => {
    const root = await createProject("static");
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain("crawlLinks: true");

    const config = (await readNitroConfig(root)).replace(/prerender\s*:\s*\{[\s\S]*?\}/m, "prerender: {\n    crawlLinks: false,\n    routes: []\n  }");
    await writeFile(path.join(root, "nitro.config.ts"), config, "utf8");
    await setTarget(root, "node");
    await runResuxCli(["prepare", root]);
    const after = await readNitroConfig(root);
    expect(after).toContain("crawlLinks: false");
    expect(after).not.toContain('"/about"');
  });
});
