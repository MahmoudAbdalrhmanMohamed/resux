import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";

// A local module that registers the documented build:before hook never ran: the
// compiler dispatched the hook before it had loaded resux.config.* and its
// modules, so the handler was registered a moment after the hook had fired. The
// table in the reference lists build:before next to the hooks that do fire, and
// a module author guards a build with it, so the moment has to be real.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("build:before from a local module", () => {
  it("runs, and receives the app root, the output directory and the mode", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-build-before-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "modules"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "build-before", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
    await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/probe.ts"] };\n');
    await writeFile(
      path.join(root, "modules", "probe.ts"),
      [
        'import { writeFileSync } from "node:fs";',
        'import path from "node:path";',
        "",
        "export default {",
        "  setup(_options: unknown, resux: { hook(name: string, handler: (payload: any) => void): void }) {",
        '    resux.hook("build:before", (payload) => {',
        '      writeFileSync(path.join(payload.appRoot, "build-before.json"), JSON.stringify(payload));',
        "    });",
        "  }",
        "};",
        "",
      ].join("\n"),
    );

    await buildProject(root);

    const recorded = JSON.parse(await readFile(path.join(root, "build-before.json"), "utf8")) as Record<string, unknown>;
    expect(recorded.appRoot).toBe(root);
    expect(recorded.mode).toBe("build");
    expect(typeof recorded.outDir).toBe("string");
    expect(path.isAbsolute(recorded.outDir as string)).toBe(true);
    expect(recorded.outDir).toBe(path.join(root, ".resux"));
  }, 180000);
});
