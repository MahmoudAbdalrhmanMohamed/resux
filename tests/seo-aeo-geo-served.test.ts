import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The seo, aeo and geo modules were covered at the builder level only: sitemap and robots asserted as strings a
// function returns, the JSON-LD and llms builders fed HTML by hand, geo's policy read back out of the build directory.
// Nothing failed when the served output broke - a page served without its head, a /sitemap.xml that 404s, a crawler
// that gets nothing. This builds a real app with the real CLI, starts the server the build produced, and reads what a
// client actually receives over HTTP.

const SECRET = "0123456789abcdef0123456789abcdef";
const bin = path.resolve("dist", "bin.js");
let root = "";
let server: ReturnType<typeof spawn> | null = null;
let baseUrl = "";

async function writeFixture(root: string, target: "node" | "static"): Promise<void> {
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "served-seo", type: "module" }));
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({
  deploy: { target: "${target}" },
  modules: ["resuxjs/seo", "resuxjs/aeo", "resuxjs/geo"],
  seo: { siteUrl: "https://example.com" },
  aeo: { siteUrl: "https://example.com", name: "Example", description: "An example site." },
  geo: { aiCrawlers: "search-only" }
});
`,
  );
  await mkdir(path.join(root, "pages"), { recursive: true });
  // The fixture resolves resuxjs to this checkout, the way an installed package would.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(process.cwd(), path.join(root, "node_modules", "resuxjs"), "dir");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><h1>Home page text</h1><p>A sentence a crawler can read.</p></main></template>\n`,
  );
  await writeFile(
    path.join(root, "pages", "about.vue"),
    `<script setup lang="ts">
import { useAeo } from "resuxjs/aeo";
useAeo({ title: "About", description: "About this site." });
</script>
<template><main><h1>About us</h1><p>About text.</p></main></template>
`,
  );
}

function runBuild(root: string): void {
  const build = spawnSync(process.execPath, [bin, "build"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
    timeout: 180_000,
  });
  if (build.status !== 0) {
    throw new Error(`build failed: ${build.stdout ?? ""}${build.stderr ?? ""}`);
  }
}

/** Waits for a killed child to be gone, so the removal that follows is not racing the process that held the files. */
function waitForExit(child: { exitCode: number | null; once: (event: "exit", listener: () => void) => unknown }): Promise<void> {
  if (child.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/**
 * Removes a tree, retrying while the OS still says it is in use. Windows keeps the build directory busy for a moment
 * after the server in it is dead, and removing in the same tick turned this file red on windows-latest with
 * `EBUSY: resource busy or locked, rmdir ...\resux-served-seo-...`. A directory left in a runner's temp folder is
 * nothing; a green suite reported red is a real cost, so the last attempt gives up quietly.
 */
async function removeWhenFree(target: string): Promise<void> {
  for (let attempt = 0; attempt <= 20; attempt++) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "resux-served-seo-"));
  await writeFixture(root, "node");
  runBuild(root);

  const port = 5300 + Math.floor(Math.random() * 300);
  server = spawn(process.execPath, [path.join(root, ".output", "server", "index.mjs")], {
    cwd: root,
    env: { ...process.env, PORT: String(port), NITRO_PORT: String(port), RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
    stdio: "ignore",
  });
  baseUrl = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("the built server did not answer");
}, 240_000);

afterAll(async () => {
  server?.kill();
  if (server) await waitForExit(server);
  if (root) await removeWhenFree(root);
});

describe("the served site carries what seo, aeo and geo promise", () => {
  it("serves a page whose head carries the site's JSON-LD and the page's canonical", async () => {
    const html = await (await fetch(`${baseUrl}/about`)).text();

    expect(html).toContain('"@type":"Organization"');
    expect(html).toContain('"@type":"WebSite"');
    expect(html).toContain('rel="canonical" href="https://example.com/about"');
  });

  it("serves the page's own text, so a client that runs no JavaScript still reads it", async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).toContain("<h1>Home page text</h1>");
    expect(html).toContain("A sentence a crawler can read.");
  });

  it("answers /sitemap.xml with the built sitemap", async () => {
    const response = await fetch(`${baseUrl}/sitemap.xml`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("xml");
    const body = await response.text();
    expect(body).toContain("<loc>https://example.com/</loc>");
    expect(body).toContain("<loc>https://example.com/about</loc>");
    expect(body).toContain("</urlset>");
  });

  it("answers /robots.txt with the crawler policy the geo config asks for", async () => {
    const response = await fetch(`${baseUrl}/robots.txt`);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("User-agent: *");
    expect(body).toContain("User-agent: OAI-SearchBot");
    expect(body).toContain("Sitemap: https://example.com/sitemap.xml");
  });

  it("answers /llms.txt with the page list a machine reader gets", async () => {
    const response = await fetch(`${baseUrl}/llms.txt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    const body = await response.text();
    expect(body).toContain("# Example");
    expect(body).toContain("> An example site.");
    expect(body).toContain("- [Home](https://example.com/)");
  });
  it("answers /llms-full.txt on a target that renders per request", async () => {
    const response = await fetch(`${baseUrl}/llms-full.txt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    const body = await response.text();
    expect(body).toContain("# Example");
    expect(body).toContain("## /");
    expect(body).toContain("A sentence a crawler can read.");
  });
  it("serves llms-full.txt with the same bytes the static build writes", async () => {
    const staticRoot = await mkdtemp(path.join(os.tmpdir(), "resux-served-seo-static-"));
    try {
      await writeFixture(staticRoot, "static");
      runBuild(staticRoot);
      const fromBuild = await readFile(path.join(staticRoot, ".output", "public", "llms-full.txt"), "utf8");
      const fromHandler = await (await fetch(`${baseUrl}/llms-full.txt`)).text();
      // Same fixture, same pages, nothing request-dependent: the two writers must agree to the byte.
      expect(fromHandler).toBe(fromBuild);
    } finally {
      await removeWhenFree(staticRoot);
    }
  });
});
