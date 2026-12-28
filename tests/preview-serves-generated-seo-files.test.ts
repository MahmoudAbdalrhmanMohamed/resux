import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { startServer } from "../src/cli.ts";

// `resux start` and `resux preview` are how a person looks at their own site before deploying it. The files the seo,
// aeo and geo modules generate - sitemap.xml, robots.txt, llms.txt, llms-full.txt - are written into .output/public,
// and servePublicFile searched only the app's public/ directory, so a preview answered 404 for all four while the
// deployment answered 200. This builds a real app with all three modules and asks the server for each file, so the
// assertion is about a response rather than about the helper that decides it.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];
const servers: Array<{ close: (callback: () => void) => void }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildAppWithGeneratedFiles(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-preview-seo-"));
  roots.push(root);
  await cp(path.join(REPO_ROOT, "templates", "default"), root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "preview-seo", private: true, type: "module" }));
  const configPath = path.join(root, "resux.config.ts");
  const config = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    config
      .replace('"resux:performance"', '"resux:performance", "resuxjs/seo", "resuxjs/aeo", "resuxjs/geo"')
      .replace('"resuxjs/fonts"', '["resuxjs/fonts", { autoScan: false }]')
      .replace("export default defineResuxConfig({", `export default defineResuxConfig({\n  seo: { siteUrl: "https://example.com" },\n  aeo: { siteName: "Example", siteUrl: "https://example.com" },\n  geo: { siteName: "Example", siteUrl: "https://example.com" },\n  deploy: { target: "static" },`),
    "utf8",
  );
  const modules = path.join(root, "node_modules");
  await mkdir(modules, { recursive: true });
  for (const entry of await readdir(path.join(REPO_ROOT, "node_modules"))) {
    if (entry === ".bin" || entry === "resuxjs") continue;
    await symlink(path.join(REPO_ROOT, "node_modules", entry), path.join(modules, entry), "dir").catch(() => undefined);
  }
  await symlink(REPO_ROOT, path.join(modules, "resuxjs"), "dir");
  const build = spawnSync(process.execPath, [path.join(REPO_ROOT, "dist", "bin.js"), "build"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", RESUX_HALAL_REPORT_SIGNING_SECRET: "preview-seo-test-secret-at-least-32-chars" },
  });
  expect(
    build.status,
    `the fixture build failed, so nothing generated the files this test asks the server for: ${(build.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" ")}`,
  ).toBe(0);
  // The premise: the build wrote all four into the deploy tree, so a 404 below is the server's doing, not the build's.
  const written = await readdir(path.join(root, ".output", "public"));
  for (const name of ["sitemap.xml", "robots.txt", "llms.txt", "llms-full.txt"]) {
    expect(written, `${name} was not generated into .output/public`).toContain(name);
  }
  return root;
}

async function serve(root: string, port: number): Promise<string> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const server = await startServer({
    appRoot: root,
    outDir: path.join(root, ".resux"),
    port,
    host: "127.0.0.1",
    open: false,
    https: false,
    dev: false,
    label: "start",
    buildOptions: {},
    securityHeaders: true,
  });
  servers.push(server);
  return `http://127.0.0.1:${port}`;
}

it("serves the generated sitemap, robots and llms files from resux start", async () => {
  const root = await buildAppWithGeneratedFiles();
  const port = 5300 + Math.floor(Math.random() * 300);
  const url = await serve(root, port);

  const expected: Array<{ path: string; type: RegExp; body: RegExp }> = [
    { path: "/sitemap.xml", type: /xml/, body: /<urlset/ },
    { path: "/robots.txt", type: /text\/plain/, body: /User-agent/i },
    { path: "/llms.txt", type: /text\/plain/, body: /^#\s/m },
    { path: "/llms-full.txt", type: /text\/plain/, body: /\S/ },
  ];
  for (const file of expected) {
    const response = await fetch(`${url}${file.path}`);
    const body = await response.text();
    expect(response.status, `${file.path} from resux start`).toBe(200);
    expect(response.headers.get("content-type") ?? "", `${file.path} content type`).toMatch(file.type);
    expect(body, `${file.path} body`).toMatch(file.body);
  }
}, 300_000);
