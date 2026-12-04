import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { getClientRuntimeSource } from "resuxjs/runtime";
import * as resux from "resuxjs";

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

describe("composable exports from the package root", () => {
  it("exposes useState, useAsyncData, useFetch, useHead and useSeoMeta as functions", () => {
    expect(typeof resux.useState).toBe("function");
    expect(typeof resux.useAsyncData).toBe("function");
    expect(typeof resux.useFetch).toBe("function");
    expect(typeof resux.useHead).toBe("function");
    expect(typeof resux.useSeoMeta).toBe("function");
  });

  it("throws the standard context error outside a component setup", () => {
    expect(() => resux.useState("counter")).toThrow("only available while executing a Resux component setup");
    expect(() => resux.useHead({ title: "x" })).toThrow("only available while executing a Resux component setup");
  });

  it("exports the same five delegating composables from the client runtime", () => {
    const clientSource = getClientRuntimeSource();
    for (const name of ["useState", "useAsyncData", "useFetch", "useHead", "useSeoMeta"]) {
      expect(clientSource).toContain(`export function ${name}(`);
    }
  });

  it("runs the root-imported composables end to end in a rendered page", async () => {
    const statsOrigin = await startServer((request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ label: "fresh bread" }));
    });

    const root = path.join(os.tmpdir(), `resux-root-exports-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "utils"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "root-exports", private: true, type: "module" }));
    // A plain module: no <script setup>, no auto-imports. It must be able to
    // import the composable from the package root.
    await writeFile(
      path.join(root, "utils", "greeting.ts"),
      `import { useState } from "resuxjs";\nexport function useGreeting() {\n  return useState("greeting", () => "marhaba");\n}\n`,
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      `<script setup>\nimport { useState, useAsyncData, useFetch, useHead, useSeoMeta } from "resuxjs";\nimport { useGreeting } from "../utils/greeting";\nconst greeting = useGreeting();\nconst count = useState("counter", () => 4177);\nconst { data: local } = await useAsyncData("local", async () => ({ label: "Ready" }));\nconst { data: stats } = await useFetch(${JSON.stringify(statsOrigin + "/api/stats")});\nuseHead({ title: "Shop Home" });\nuseSeoMeta({ description: "warm bakery" });\n</script>\n<template><main><h1>{{ greeting.value }}</h1><p>{{ count.value }}</p><b>{{ local.label }}</b><span>{{ stats.label }}</span></main></template>`,
    );
    await buildProject(root);

    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("marhaba");
    expect(html).toContain("4177");
    expect(html).toContain("Ready");
    expect(html).toContain("fresh bread");
    expect(html).toContain("<title>Shop Home</title>");
    expect(html).toContain("warm bakery");
  });
});
