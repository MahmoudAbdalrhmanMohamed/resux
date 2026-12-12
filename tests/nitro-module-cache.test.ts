import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { runResuxCli } from "../src/cli.ts";

const roots: string[] = [];
const FIXED_NAME_ROUTES = [
  "/__resux/handlers/**",
  "/__resux/plugins/**",
  "/__resux/middleware/**",
  "/__resux/vue-islands/**",
  "/__resux/runtime-client.mjs",
  "/__resux/client-enhancements.mjs",
];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-module-cache-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name, private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

function blockFor(config: string, route: string): string | null {
  const escaped = route.replace(/[/.*]/g, (character) => `\\${character}`);
  const match = config.match(new RegExp(`"${escaped}": \\{[^}]*\\}`));
  return match ? match[0] : null;
}

// Component, plugin, middleware and island modules keep the same file name between builds, so they must never be
// cached as immutable. Only content-hashed paths (runtime client, chunks) get the long cache.

describe("fixed-name module caching", () => {
  it("keeps module entries at no-store in a generated nitro.config.ts and hashed paths immutable", async () => {
    const root = await scaffold("generate");
    await runResuxCli(["check", root, "--fix"]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    for (const route of FIXED_NAME_ROUTES) {
      const block = blockFor(config, route);
      expect(block, route).not.toBeNull();
      expect(block).toContain('"cache-control": "no-store"');
      expect(block).not.toContain("immutable");
    }
    expect(config).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(config).toContain('"/__resux/chunks/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(config).toContain('"/__resux/assets/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
  }, 60000);

  // The template ships the same rules the generator writes, so a fresh scaffold and a prepared project agree. Both
  // are held to the same two shapes: no-store on the fixed-name routes, immutable on the content-hashed ones.
  it("keeps the default template in sync", async () => {
    const template = await readFile(path.resolve(__dirname, "../templates/default/nitro.config.ts"), "utf8");
    for (const route of FIXED_NAME_ROUTES) {
      const block = blockFor(template, route);
      expect(block, route).not.toBeNull();
      expect(block).toContain('"cache-control": "no-store"');
      expect(block).not.toContain("immutable");
    }
    expect(template).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(template).toContain('"/__resux/chunks/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(template).toContain('"/__resux/assets/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
  });

  it("rewrites an existing config's immutable module rules to no-store and leaves hashed rules alone", async () => {
    const root = await scaffold("upgrade");
    const immutableBlock = (route: string) =>
      `    "${route}": {\n      headers: {\n        "cache-control": "public, max-age=31536000, immutable"\n      }\n    },\n`;
    const rules = FIXED_NAME_ROUTES.map(immutableBlock).join("");
    await writeFile(
      path.join(root, "nitro.config.ts"),
      `export default {\n  routeRules: {\n${rules}    "/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } },\n    "/api/**": { headers: { "cache-control": "no-store" } }\n  }\n};\n`,
      "utf8",
    );
    await runResuxCli(["prepare", root]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    for (const route of FIXED_NAME_ROUTES) {
      const block = blockFor(config, route);
      expect(block, route).not.toBeNull();
      expect(block).toContain('"cache-control": "no-store"');
    }
    expect(config).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(config).toContain('"/__resux/chunks/**"');
    expect(config).toContain('"/__resux/assets/**"');
    await runResuxCli(["prepare", root]);
    expect(await readFile(path.join(root, "nitro.config.ts"), "utf8")).toBe(config);
  }, 60000);

  it("writes the performance module's asset and payload header values into the generated nitro config", async () => {
    const configured = await scaffold("headers-configured");
    await writeFile(
      path.join(configured, "resux.config.ts"),
      'export default defineResuxConfig({ modules: [["resux:performance", { assetMaxAge: 60, routePayloadNoStore: false }]] })\n',
      "utf8",
    );
    await runResuxCli(["check", configured, "--fix"]);
    const config = await readFile(path.join(configured, "nitro.config.ts"), "utf8");
    expect(config).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=60, immutable" } }');
    expect(config).toContain('"/__resux/chunks/**": { headers: { "cache-control": "public, max-age=60, immutable" } }');
    expect(config).toContain('"/__resux/assets/**": { headers: { "cache-control": "public, max-age=60, immutable" } }');
    expect(blockFor(config, "/__resux/image")).toContain('"cache-control": "public, max-age=60, immutable"');
    expect(blockFor(config, "/__resux/video")).toContain('"cache-control": "public, max-age=60, immutable"');
    // routePayloadNoStore: false means no rule at all for the payload endpoint, which is what the module documents.
    expect(blockFor(config, "/__resux/route")).toBeNull();

    const defaults = await scaffold("headers-default");
    await writeFile(
      path.join(defaults, "resux.config.ts"),
      'export default defineResuxConfig({ modules: ["resux:performance"] })\n',
      "utf8",
    );
    await runResuxCli(["check", defaults, "--fix"]);
    const defaultConfig = await readFile(path.join(defaults, "nitro.config.ts"), "utf8");
    expect(defaultConfig).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(blockFor(defaultConfig, "/__resux/route")).toContain('"cache-control": "no-store"');

    const noModule = await scaffold("headers-none");
    await runResuxCli(["check", noModule, "--fix"]);
    const bareConfig = await readFile(path.join(noModule, "nitro.config.ts"), "utf8");
    expect(bareConfig).toContain('"/__resux/runtime/**": { headers: { "cache-control": "public, max-age=31536000, immutable" } }');
    expect(blockFor(bareConfig, "/__resux/route")).toContain('"cache-control": "no-store"');
  }, 90000);

  it("tells the media handlers whether assetMaxAge was chosen by the app or is the default", async () => {
    const configured = await scaffold("media-configured");
    await writeFile(
      path.join(configured, "resux.config.ts"),
      'export default defineResuxConfig({ modules: [["resux:performance", { assetMaxAge: 60 }]] })\n',
      "utf8",
    );
    await buildProject(configured, path.join(configured, ".resux"));
    const configuredManifest = await readFile(path.join(configured, ".resux", "server", "manifest.mjs"), "utf8");
    expect(configuredManifest).toContain('"assetMaxAgeConfigured": true');

    const defaults = await scaffold("media-default");
    await writeFile(
      path.join(defaults, "resux.config.ts"),
      'export default defineResuxConfig({ modules: [["resux:performance", {}]] })\n',
      "utf8",
    );
    await buildProject(defaults, path.join(defaults, ".resux"));
    const defaultManifest = await readFile(path.join(defaults, ".resux", "server", "manifest.mjs"), "utf8");
    expect(defaultManifest).toContain('"assetMaxAgeConfigured": false');
  }, 90000);

  it("marks component and island modules no-store in the runtime manifest", async () => {
    const root = await scaffold("manifest");
    await writeFile(path.join(root, "resux.config.ts"), 'export default defineResuxConfig({ modules: ["resux:performance"] })\n', "utf8");
    await buildProject(root, path.join(root, ".resux"));
    const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
    const rules = manifest.slice(manifest.indexOf("export const routeRules = {"));
    const ruleFor = (route: string): string => {
      const escaped = route.replace(/[/.*]/g, (character) => `\\${character}`);
      const match = rules.match(new RegExp(`"${escaped}": \\{[\\s\\S]*?\\n  \\}`));
      expect(match, route).not.toBeNull();
      return match![0];
    };
    expect(ruleFor("/__resux/handlers/**")).toContain('"cache": false');
    expect(ruleFor("/__resux/vue-islands/**")).toContain('"cache": false');
    // Hashed asset paths are not registered by the module any more: their cache-control comes from the generated
    // nitro.config.ts, which reads assetMaxAge. One source per header value.
    expect(rules).not.toContain('"/__resux/runtime/**"');
  }, 120000);
});
