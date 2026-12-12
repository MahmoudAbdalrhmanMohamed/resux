import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The build warned "No Node icon sources are registered" next to a successful icon resolve, and a custom SVG collection
// icon came out as the placeholder. The package is marked sideEffects: false, so the bundler dropped the bare import
// that registered the loaders. Each Node entry now calls the registration, which a bundler cannot drop.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

const warnings: string[] = [];
let html = "";

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-icon-sources-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "assets", "icons"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icon-sources", private: true, type: "module" }));
  await writeFile(
    path.join(root, "assets", "icons", "logo.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h22v22H1z"/></svg>',
  );
  await writeFile(
    path.join(root, "resux.config.ts"),
    "export default { runtimeConfig: { public: { icons: { customCollectionsDir: 'assets/icons' } } } };\n",
  );
  await writeFile(path.join(root, "pages", "index.vue"), '<template><main><Icon name="custom:logo" /></main></template>');
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    await buildProject(root);
  } finally {
    console.warn = original;
  }
  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
}, 120000);

describe("custom icon collection at build time", () => {
  it("inlines the custom SVG instead of a placeholder", () => {
    expect(html.slice(html.indexOf("<svg"), html.indexOf("<svg") + 200)).toContain("M1 1h22v22H1z");
  });

  it("does not claim that no Node icon sources are registered", () => {
    expect(warnings.filter((line) => line.includes("No Node icon sources"))).toEqual([]);
    expect(warnings.filter((line) => line.includes("could not be resolved"))).toEqual([]);
  });
});

// The in-process cases above resolve the sources through the TypeScript entry, where a bare import still runs. The
// defect only existed in the bundled dist, so hold the dist to it: every Node entry must contain the registration call.
describe.skipIf(!existsSync(path.resolve("dist", "compiler", "implementation.js")))("the built entries", () => {
  for (const entry of ["compiler/implementation.js", "runtime/index.js", "icons/index.js"]) {
    it(`${entry} calls the Node icon source registration`, async () => {
      const text = await readFile(path.resolve("dist", entry), "utf8");
      expect(text).toMatch(/registerNodeIconSources\(\);/);
    });
  }
});
