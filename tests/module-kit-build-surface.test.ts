import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";

// Three of the kit's build methods had no test that would fail if they stopped working: addTypeTemplate, extendPages and
// extendViteConfig. Each case below builds a real app through the compiler with a module that calls one of them, and
// asserts on what the build produced rather than on the contributions object - a page the extender renamed, a file the
// type template wrote, a Vite plugin the extender installed that actually ran.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildWithModule(moduleSource: string): Promise<{ root: string; outDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-kit-build-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "modules"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "kit-build", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "modules", "probe.ts"), moduleSource);
  await writeFile(path.join(root, "resux.config.ts"), 'export default { modules: ["./modules/probe.ts"] };\n');
  await buildProject(root);
  return { root, outDir: path.join(root, ".resux") };
}

describe("the kit's build methods, observed in a build", () => {
  it("extendPages changes the routes the build emits", async () => {
    const { root, outDir } = await buildWithModule([
      "export default {",
      '  name: "rename-route",',
      "  setup(_options: unknown, resux: any) {",
      "    resux.extendPages((pages: any[]) => {",
      "      for (const page of pages) {",
      '        if (page.path === "/") page.path = "/home";',
      "      }",
      "    });",
      "  }",
      "};",
      "",
    ].join("\n"));

    const manifest = await import(`${new URL(`file://${path.join(outDir, "server", "manifest.mjs")}`).href}?t=${Date.now()}`);
    const paths = (manifest.routes as Array<{ path: string }>).map((route) => route.path);
    expect(paths, "the route the extender renamed").toContain("/home");
    expect(paths, "the route the extender replaced").not.toContain("/");
    expect(manifest.matchRoute("/home"), "the renamed route is the one that matches").toBeTruthy();
    expect(root).toBeTruthy();
  }, 120_000);

  it("addTypeTemplate writes the generated declaration into the build", async () => {
    const { outDir } = await buildWithModule([
      "export default {",
      '  name: "type-template",',
      "  setup(_options: unknown, resux: any) {",
      '    resux.addTypeTemplate({ filename: "probe.d.ts", getContents: () => "export type Probe = 1;\\n" });',
      "  }",
      "};",
      "",
    ].join("\n"));

    const written = await readFile(path.join(outDir, "templates", "probe.d.ts"), "utf8");
    expect(written).toBe("export type Probe = 1;\n");
  }, 120_000);

  it("extendViteConfig reaches the Vite build that runs", async () => {
    const { root } = await buildWithModule([
      'import { writeFileSync } from "node:fs";',
      'import path from "node:path";',
      "",
      "export default {",
      '  name: "vite-extend",',
      "  setup(_options: unknown, resux: any) {",
      "    resux.extendViteConfig((config: any) => {",
      "      const marker = path.join(resux.rootDir, \"vite-extender-ran.txt\");",
      "      config.plugins = [",
      "        ...(config.plugins ?? []),",
      "        { name: \"resux-probe-extender\", buildStart() { writeFileSync(marker, \"ran\"); } }",
      "      ];",
      "    });",
      "  }",
      "};",
      "",
    ].join("\n"));

    // The marker is written by a Vite plugin the extender installed, so its presence means the extended config is the
    // config the client build actually ran with.
    const marker = await readFile(path.join(root, "vite-extender-ran.txt"), "utf8").catch(() => null);
    expect(marker, "the Vite plugin the extender installed ran").toBe("ran");
  }, 120_000);
});
