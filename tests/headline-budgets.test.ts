import { brotliCompressSync, gzipSync } from "node:zlib";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { renderAppAsync, renderDocument } from "resuxjs/runtime";

// The README and the announcement quote sizes: the client runtime chunk and the .gz and .br copies `resux build` writes
// beside it, and what a page with an island loads. Nothing failed if those grew, so a size regression reached users
// before it reached CI. The per-feature budgets (the snapshot program, the theme script) are pinned in their own tests
// the same way; these are the headline totals.
//
// The ruler is the one this repository can reproduce: templates/default built by this checkout, so the Vite the lockfile
// pins. That is deliberately not the 185,878 B the README quoted before, which was measured on Vite 8.4.4 from an
// installed app; the same framework source gives 187,282 B here, and the difference is the minifier, not the code.
//
// This measures the chunk the compiler writes under .resux/client, which is nine bytes larger than the chunk `resux
// build` writes: the README quotes the built file, 187,273 B raw / 58,763 gzip / 50,857 brotli, and this quotes what the
// runner sees. Brotli also moves by tens of bytes between builds of identical source, which is why the caps are
// percentages rather than exact figures.
//
// Sizes are measured on the files the build wrote, uncompressed on disk plus gzip and brotli at Node's default level.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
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
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
  await buildProject(root);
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

describe("the headline sizes the README quotes", () => {
  it("keeps the client runtime chunk inside its budget", async () => {
    const { clientDir } = await buildDefaultTemplate();
    const files = (await readdir(path.join(clientDir, "chunks"))).filter((file) => file.startsWith("runtime-client"));
    expect(files).toHaveLength(1);
    const bytes = await readFile(path.join(clientDir, "chunks", files[0]));

    // Measured on this ruler: 187,282 raw, 58,865 gzip, 50,887 brotli. The caps sit about 1.5% above, so a feature
    // that adds a few hundred bytes passes and a runtime that doubles does not.
    expect(bytes.length, "client runtime chunk, raw").toBeLessThan(190_000);
    expect(gzipSync(bytes).length, "client runtime chunk, gzip").toBeLessThan(60_000);
    expect(brotliCompressSync(bytes).length, "client runtime chunk, brotli").toBeLessThan(52_000);
  }, 240_000);

  it("keeps what a page loads inside its budget, island and plain", async () => {
    const { root, clientDir } = await buildDefaultTemplate();
    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const pageFor = async (routePath: string): Promise<string> => {
      const matched = manifest.matchRoute(routePath);
      expect(matched, `no route matched ${routePath}`).toBeTruthy();
      const result = await renderAppAsync({
        page: matched.route.component,
        components: manifest.components,
        layouts: manifest.layouts,
        modules: manifest.modules,
        vueIslands: manifest.vueIslands,
        vueIslandRenderers: manifest.vueIslandRenderers,
        runtimeConfig: manifest.runtimeConfig,
        appHead: manifest.appHead,
        route: { path: routePath, params: matched.params ?? {}, query: {}, fullPath: routePath },
      } as never);
      return renderDocument(result as never, "Page", { runtimeClientSrc: manifest.runtimeClientSrc ?? undefined } as never);
    };

    // The template's island page. Measured on this ruler: 306,172 B in four files. It is the whole script cost of the
    // page, so a budget here covers the island's own module, the runtime behind it and the handler modules.
    const islandBytes = await loadedBytes(clientDir, await pageFor("/"));
    expect(islandBytes, "every script byte the island page loads").toBeLessThan(315_000);

    // A page with no client work at all still ships nothing, which is the other half of the same claim.
    const plainBytes = await loadedBytes(clientDir, await pageFor("/about"));
    expect(plainBytes, "every script byte a page with no client work loads").toBe(0);
  }, 240_000);
});
