import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { getClientRuntimeSource } from "resuxjs/runtime";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

// A real project build with a real enhancement module that imports a real installed package. The package is written into
// the fixture's own node_modules so the client build resolves it exactly the way a user's project would.
async function createApp(): Promise<string> {
  const root = await mkdtemp(
    path.join(os.tmpdir(), "resux-enhancement-package-css-"),
  );
  roots.push(root);
  const packageDir = path.join(root, "node_modules", "fake-widget");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "enhancements"), { recursive: true });
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(root, "pages", "index.vue"),
    '<template><main><div class="carousel" data-resux-enhancement="widget">slides</div></main></template>\n',
    "utf8",
  );
  await writeFile(
    path.join(root, "enhancements", "widget.client.ts"),
    'export const widgetEnhancement = defineClientEnhancement("widget", async () => {\n' +
      '  const { widget } = await import("fake-widget")\n' +
      "  return () => { void widget }\n" +
      "})\n",
    "utf8",
  );
  await writeFile(
    path.join(packageDir, "package.json"),
    `${JSON.stringify(
      {
        name: "fake-widget",
        version: "1.0.0",
        main: "index.js",
        exports: { ".": "./index.js", "./style.css": "./style.css" },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    path.join(packageDir, "index.js"),
    "export const widget = 1;\n",
    "utf8",
  );
  await writeFile(
    path.join(packageDir, "style.css"),
    ".fake-widget { display: flex; }\n",
    "utf8",
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    "export default defineResuxConfig({\n" +
      "  packages: {\n" +
      '    mode: { "fake-widget": "progressive" },\n' +
      '    css: { "fake-widget": ["fake-widget/style.css"] }\n' +
      "  }\n" +
      "})\n",
    "utf8",
  );
  return root;
}

const readClientEnhancementManifest = (root: string): Promise<string> =>
  readFile(
    path.join(root, ".resux", "client", "client-enhancements.mjs"),
    "utf8",
  );

describe("client enhancement package CSS", () => {
  it("records the CSS-configured packages each enhancement imports", async () => {
    const root = await createApp();
    await buildProject(root);
    const manifestSource = await readClientEnhancementManifest(root);
    expect(manifestSource).toContain(
      'export const clientEnhancementPackages = {"widget":["fake-widget"]};',
    );
    expect(manifestSource).toContain(
      "globalThis.__RESUX_CLIENT_ENHANCEMENT_PACKAGES__ = clientEnhancementPackages;",
    );
  });

  it("leaves an enhancement with no CSS-configured package out of the map", async () => {
    const root = await createApp();
    await writeFile(
      path.join(root, "enhancements", "plain.client.ts"),
      'export const plainEnhancement = defineClientEnhancement("plain", async () => () => {})\n',
      "utf8",
    );
    await buildProject(root);
    const manifestSource = await readClientEnhancementManifest(root);
    expect(manifestSource).toContain(
      'clientEnhancementPackages = {"widget":["fake-widget"]};',
    );
    expect(manifestSource).not.toContain('"plain":[');
  });

  it("emits no registry at all when a project has no enhancements", async () => {
    const root = await createApp();
    await rm(path.join(root, "enhancements"), { recursive: true, force: true });
    await buildProject(root);
    const manifestSource = await readClientEnhancementManifest(root);
    expect(manifestSource).toBe("export const clientEnhancements = [];\n");
    expect(manifestSource).not.toContain("clientEnhancementPackages");
    expect(manifestSource).not.toContain(
      "__RESUX_CLIENT_ENHANCEMENT_PACKAGES__",
    );
  });

  it("injects the package stylesheet before the enhancement setup runs", async () => {
    const root = await createApp();
    await buildProject(root);
    const runtime = getClientRuntimeSource();
    const injectIndex = runtime.indexOf(
      "injectEnhancementPackageCss(target, normalized)",
    );
    const setupIndex = runtime.indexOf(
      "createEnhancementSetupPayload(trigger, normalizedEnhancementOptions)",
    );
    expect(injectIndex).toBeGreaterThan(-1);
    expect(setupIndex).toBeGreaterThan(-1);
    expect(injectIndex).toBeLessThan(setupIndex);
    expect(runtime).toContain("__RESUX_CLIENT_ENHANCEMENT_PACKAGES__");
  });
});
