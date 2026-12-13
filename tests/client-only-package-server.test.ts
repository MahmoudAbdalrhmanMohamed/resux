import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// packages.clientOnly promises a package never runs on the server. A page that statically imported one still
// evaluated it there: a package that touches `window` at load threw during SSR, and one that survived rendered
// half a value into the HTML. The server module now gets a stub binding; the browser module keeps the real import.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

let origin = "";
let root = "";
const serverLog: string[] = [];
const buildWarnings: string[] = [];

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

beforeAll(async () => {
  root = path.join(os.tmpdir(), `resux-client-only-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules", "rx-needs-window"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "client-only", private: true, type: "module" }));
  await writeFile(
    path.join(root, "node_modules", "rx-needs-window", "package.json"),
    JSON.stringify({ name: "rx-needs-window", version: "1.0.0", type: "module", main: "index.js" }),
  );
  await writeFile(
    path.join(root, "node_modules", "rx-needs-window", "index.js"),
    "const w = window.innerWidth;\nexport const version = '4.6.3-' + w;\nexport default { version };\n",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default { packages: { clientOnly: ['rx-needs-window'] } };\n");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup>\nimport widget, { version } from 'rx-needs-window';\nconst shown = version;\n</script>\n<template><main><p id="v">lib version {{ shown }}</p></main></template>`,
  );
  await mkdir(path.join(root, "components"), { recursive: true });
  await writeFile(
    path.join(root, "components", "Lazy.vue"),
    `<script setup>\nconst lib = useClientPackage('rx-needs-window');\n</script>\n<template><span>lazy</span></template>`,
  );
  const origWarn = console.warn;
  console.warn = (...args: unknown[]) => {
    buildWarnings.push(args.map(String).join(" "));
  };
  try {
    await buildProject(root);
  } finally {
    console.warn = origWarn;
  }
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    nodeHandler(request, response);
  });
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    serverLog.push(args.map(String).join(" "));
  };
  closers.push(async () => {
    console.error = origError;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, 120000);

describe("packages.clientOnly with a static import", () => {
  it("serves the page with 200 and never runs the package on the server", async () => {
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    expect(serverLog.join("\n")).not.toContain("window is not defined");
  });

  it("keeps the package out of the server output", async () => {
    // The package's own code (its window.innerWidth read), not its name: the config legitimately names it.
    const files = [
      ...(await walk(path.join(root, ".resux", "server"))),
      ...(await walk(path.join(root, ".resux", "server-bundle"))),
    ].filter((file) => /\.(mjs|js)$/.test(file));
    const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
    expect(sources.some((source) => source.includes("innerWidth"))).toBe(false);
  });

  it("does not render a half value into the server HTML", async () => {
    const html = await (await fetch(`${origin}/`)).text();
    expect(html).not.toContain("4.6.3");
  });

  it("keeps the real import in the browser module", async () => {
    const files = (await walk(path.join(root, ".resux", "client"))).filter((file) => file.endsWith(".mjs"));
    const sources = await Promise.all(files.map((file) => readFile(file, "utf8")));
    expect(sources.some((source) => source.includes("innerWidth"))).toBe(true);
  });

  it("warns once about the static import, naming the file and useClientPackage", () => {
    const hits = buildWarnings.filter((line) => line.includes("packages.clientOnly"));
    expect(hits).toHaveLength(1);
    // The message names the file with the platform's separator, so compare on one separator for both.
    expect(hits[0].replaceAll("\\", "/")).toContain("pages/index.vue");
    expect(hits[0]).toContain("useClientPackage");
  });

  it("stays silent for a component that reads the package with useClientPackage", () => {
    expect(buildWarnings.some((line) => line.includes("Lazy.vue"))).toBe(false);
  });
});
