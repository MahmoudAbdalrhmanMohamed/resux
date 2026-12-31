import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNitroConfig, runResuxCli } from "../src/cli.js";

// The scaffolder shipped a hand-written nitro.config.ts that its own prepare step then rewrote: the generated plugins
// list, the .resux/public asset entry, the immutable asset rules and the no-store module rules were inserted by string
// edits, and the result had broken indentation. A fresh scaffold now ships exactly the file prepare would write, so
// prepare has nothing to change.

const templatePath = path.resolve(import.meta.dirname, "../templates/default/nitro.config.ts");

// Windows checks the template out with CRLF, so both sides are compared with LF. What has to match is the file's
// content, and a platform's line endings are not content here.
const withLf = (text: string): string => text.replaceAll("\r\n", "\n");

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = 0;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("the scaffold's nitro.config.ts", () => {
  it("is exactly what the framework generates for a new project", async () => {
    const template = await readFile(templatePath, "utf8");
    expect(withLf(template)).toBe(createNitroConfig());
  });

  it("already carries the entries prepare used to insert", async () => {
    const template = await readFile(templatePath, "utf8");
    expect(template).toContain("getResuxGeneratedPlugins");
    expect(template).toContain('dir: ".resux/public"');
    expect(template).toContain('"cache-control": "no-store"');
    expect(template).toContain("immutable");
    expect(template).toContain("cloudflare");
    // The app-root aliases server handlers import through have to survive the move to the generated file. They name the
    // directory the config itself sits in, resolved when it runs, so the file is the same on every machine.
    expect(template).toContain('"@": appRootAlias');
    expect(template).toContain('"~": appRootAlias');
    expect(template).toContain("fileURLToPath(import.meta.url)");
  });

  it("is left alone by prepare, with nothing to warn about", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-scaffold-nitro-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "scaffold-nitro", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
      "utf8",
    );
    const template = await readFile(templatePath, "utf8");
    const configFile = path.join(root, "nitro.config.ts");
    await writeFile(configFile, template, "utf8");

    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      await runResuxCli(["prepare", root]);
    } finally {
      console.warn = original;
    }

    // "registers getResuxGeneratedPlugins in a shape this build does not recognise" is the warning this pins: it told
    // every fresh scaffold that ranged requests would be served whole, and it made prepare the wrong place to look.
    expect(warnings.filter((line) => line.includes("nitro.config.ts"))).toEqual([]);
    expect(withLf(await readFile(configFile, "utf8"))).toBe(withLf(template));
  }, 120000);
});
