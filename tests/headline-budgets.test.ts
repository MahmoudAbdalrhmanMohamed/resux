import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { renderAppAsync, renderDocument } from "resuxjs/runtime";

// The README and the announcement quote sizes: the client runtime chunk and the .gz and .br copies `resux build` writes
// beside it. Nothing failed if those grew, so a size regression reached users before it reached CI. The per-feature
// budgets (the snapshot program, the theme script) are pinned in their own tests the same way; these are the headline
// totals.
//
// What a page loads is pinned separately, on the packed artifact and in a real browser, by scripts/test-perf-budgets.mjs.
// It used to be measured here by rendering the template in this process, but a temp project with only vue and @vue
// symlinked cannot compile an island for the server: every run warned that CounterIsland was served client-only, and the
// bytes it counted belonged to a page no build produces. The zero-script half of that claim stays here, because a page
// with no client work renders without any island.
//
// The ruler is the one this repository can reproduce: templates/default built by this checkout, so the Vite the lockfile
// pins. That is deliberately not the 185,878 B the README quoted before, which was measured on Vite 8.4.4 from an
// installed app; the same framework source built by this checkout is larger, 188,017 B at 5ff78e84, and the difference
// is the minifier, not the code.
//
// This measures the chunk the compiler writes under .resux/client. The claim that this copy and the one `resux build`
// deploys to .output/public/__resux/chunks are the same bytes used to be an assumption written down as a fact, measured
// once at 415a1981 and 5ff78e84. The last test in this file asserts it on a real build instead: same hashed filename and
// same md5, for the client runtime and the media chunk. So a figure here and a figure from a built app agree to the byte
// on the same build because a test says so, not because a comment does. Between two builds the runtime chunk can move in one place only, the hashed media
// filename it imports, and that changes no size. This comment used to say the runner's chunk was nine bytes larger than
// the built one, and nothing reproduced it. Brotli also moves by tens of bytes between builds of identical source, which
// is why the caps sit a margin above the measured figure rather than being pinned to it.
//
// Sizes are measured on the files the build wrote, uncompressed on disk plus gzip and brotli at Node's default level.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
// One source of truth for the caps: perf-budgets.json, shared with scripts/test-perf-budgets.mjs.
const PERF_BUDGETS = JSON.parse(await readFile(path.join(REPO_ROOT, "perf-budgets.json"), "utf8"));
const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildDefaultTemplate(): Promise<{ root: string; clientDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-headline-"));
  roots.push(root);
  await cp(path.join(REPO_ROOT, "templates", "default"), root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "headline", private: true, type: "module" }));
  // The template's stylesheet names Inter, and the fonts module self-hosts a named family by fetching it from its
  // provider. That made this size check depend on the network: on 25 Dec 2026 a 503 from raw.githubusercontent.com
  // turned the build red here, in the quality gate, for a budget that had not moved. What this test measures is the
  // client chunk, so the fixture turns the scan off and the budget is proven without a network round trip. Everything
  // else in the template's config stays exactly as shipped.
  const configPath = path.join(root, "resux.config.ts");
  const config = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    config.replace('"resuxjs/fonts"', '["resuxjs/fonts", { autoScan: false }]'),
    "utf8",
  );
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
  await buildProject(root);
  // The premise, asserted: nothing was fetched and nothing was self-hosted, so this build cannot fail because a font CDN
  // had a bad minute. A family left to the browser is the documented outcome of the scan being off.
  expect(await readdir(path.join(root, "public", "_resux", "fonts")).catch(() => [])).toEqual([]);
  return { root, clientDir: path.join(root, ".resux", "client") };
}

/** The modules a page loads: the runtime from the bootstrap block, each scope's handler, each island it renders, and
 *  their imports, transitively. */
async function loadedBytes(clientDir: string, document: string): Promise<number> {
  const urls = new Set<string>();
  const block = (id: string): Record<string, any> | null => {
    const match = document.match(new RegExp(`<script[^>]*id="${id}"[^>]*>([\\s\\S]*?)</script>`));
    return match ? JSON.parse(match[1]) : null;
  };
  const boot = block("__rxb");
  if (typeof boot?.r === "string") urls.add(boot.r);
  const payload = block("__rx_payload");
  if (payload) {
    for (const scope of Object.values(payload.scopes ?? {}) as Array<{ moduleId?: string }>) {
      const url = scope.moduleId ? payload.modules?.[scope.moduleId] : undefined;
      if (typeof url === "string") urls.add(url);
    }
    for (const match of document.matchAll(/data-rx-vue-island="([^"]+)"/g)) {
      const url = payload.vueIslands?.[match[1]];
      if (typeof url === "string") urls.add(url);
    }
  }
  const seen = new Map<string, number>();
  const queue = [...urls].map((url) => path.join(clientDir, url.replace(/^\/__resux\//, "")));
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    const bytes = await readFile(file).catch(() => null);
    if (!bytes) throw new Error(`the page names ${file}, which the build did not write`);
    seen.set(file, bytes.length);
    const source = bytes.toString("utf8");
    for (const match of source.matchAll(/(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.mjs)["']/g)) {
      queue.push(path.resolve(path.dirname(file), match[1]));
    }
  }
  return [...seen.values()].reduce((total, size) => total + size, 0);
}

/** The same template, built the way a project builds it: the app's own CLI, which runs Nitro and writes the deployed
 *  public tree. The budget above measures the compiler's staging copy; this exists so the two copies can be compared. */
async function buildDefaultTemplateWithCli(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-headline-cli-"));
  roots.push(root);
  await cp(path.join(REPO_ROOT, "templates", "default"), root, { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "headline-cli", private: true, type: "module" }));
  const configPath = path.join(root, "resux.config.ts");
  const config = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    config.replace('"resuxjs/fonts"', '["resuxjs/fonts", { autoScan: false }]'),
    "utf8",
  );
  // The app installs nothing: every dependency is this checkout's, linked in by name, which is what keeps the build
  // offline. resuxjs is linked to the checkout itself.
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
    env: { ...process.env, NO_COLOR: "1" },
  });
  // A build that did not run is not a passing comparison: it would leave two absent files, and two absences are equal.
  expect(
    build.status,
    `\`resux build\` failed in the fixture, so there is no deployed copy to compare: ${(build.stderr ?? "").split("\n").filter(Boolean).slice(-3).join(" ")}`,
  ).toBe(0);
  return root;
}

async function md5(file: string): Promise<string> {
  return createHash("md5").update(await readFile(file)).digest("hex");
}

describe("the headline sizes the README quotes", () => {
  it("keeps the client runtime chunk inside its budget", async () => {
    const { clientDir } = await buildDefaultTemplate();
    const files = (await readdir(path.join(clientDir, "chunks"))).filter((file) => file.startsWith("runtime-client"));
    expect(files).toHaveLength(1);
    const bytes = await readFile(path.join(clientDir, "chunks", files[0]));

    // The caps in perf-budgets.json are 190,000 raw, 60,000 gzip and 52,000 brotli: fixed numbers rather than
    // percentages, so a feature that adds a few hundred bytes passes and a runtime that doubles does not.
    expect(bytes.length, "client runtime chunk, raw").toBeLessThan(PERF_BUDGETS.shippedChunkRawBytes);
    expect(gzipSync(bytes).length, "client runtime chunk, gzip").toBeLessThan(PERF_BUDGETS.shippedChunkGzipBytes);
    expect(brotliCompressSync(bytes).length, "client runtime chunk, brotli").toBeLessThan(PERF_BUDGETS.shippedChunkBrotliBytes);
  }, 240_000);

  it("keeps a page with no client work at zero script bytes", async () => {
    const { root, clientDir } = await buildDefaultTemplate();
    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const matched = manifest.matchRoute("/about");
    expect(matched, "no route matched /about").toBeTruthy();
    const result = await renderAppAsync({
      page: matched.route.component,
      components: manifest.components,
      layouts: manifest.layouts,
      modules: manifest.modules,
      vueIslands: manifest.vueIslands,
      vueIslandRenderers: manifest.vueIslandRenderers,
      runtimeConfig: manifest.runtimeConfig,
      appHead: manifest.appHead,
      route: { path: "/about", params: matched.params ?? {}, query: {}, fullPath: "/about" },
    } as never);
    const document = renderDocument(result as never, "Page", { runtimeClientSrc: manifest.runtimeClientSrc ?? undefined } as never);

    // The template's about page has no client work at all, which is the half of the resume claim that can be checked
    // without a browser: it names no module, and the document carries no <script src>.
    expect(await loadedBytes(clientDir, document), "every script byte a page with no client work loads").toBe(0);
    expect(document, "a page with no client work has no external script").not.toMatch(/<script[^>]+src=/);
  }, 240_000);

  it("writes the deployed chunk byte for byte as the build's staging copy", async () => {
    const root = await buildDefaultTemplateWithCli();
    const staged = path.join(root, ".resux", "client", "chunks");
    const shipped = path.join(root, ".output", "public", "__resux", "chunks");
    for (const [label, prefix] of [["client runtime", "runtime-client"], ["media runtime", "media-"]] as const) {
      const stagedFiles = (await readdir(staged)).filter((file) => file.startsWith(prefix) && file.endsWith(".mjs"));
      const shippedFiles = (await readdir(shipped)).filter((file) => file.startsWith(prefix) && file.endsWith(".mjs"));
      expect(stagedFiles, `${label}: the build's staging copy`).toHaveLength(1);
      expect(shippedFiles, `${label}: the deployed copy`).toHaveLength(1);
      // The name carries the content hash, so a different name is already a different file.
      expect(shippedFiles[0], `${label}: deployed filename`).toBe(stagedFiles[0]);
      const [stagedHash, shippedHash] = await Promise.all([
        md5(path.join(staged, stagedFiles[0])),
        md5(path.join(shipped, shippedFiles[0])),
      ]);
      expect(shippedHash, `${label}: deployed bytes against the staged copy ${stagedFiles[0]}`).toBe(stagedHash);
    }
  }, 300_000);
});
