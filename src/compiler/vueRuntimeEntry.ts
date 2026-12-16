/**
 * The file the island builds alias `vue` to.
 *
 * `require.resolve("vue")` answers with node_modules/vue/index.js, the CommonJS production build that carries the
 * template compiler, and a CommonJS module cannot be tree-shaken, so every island shipped baseCompile, baseParse and
 * the rest of the compiler even though @vitejs/plugin-vue compiles an island's template at build time and nothing in
 * Resux offers runtime template compilation. Resolving the runtime-only ESM build instead keeps the same public API
 * minus the compiler.
 *
 * The subpath can fail to resolve on a Vue layout that does not expose it, and the fallback then returns the full
 * build, so the 52 KB comes back. Falling back silently is the fail-open shape this sweep is fixing, so the fallback
 * warns once per build and names both the entry it wanted and the one it used.
 */
import { existsSync } from "node:fs";
import path from "node:path";

export const VUE_RUNTIME_ENTRY = "vue/dist/vue.runtime.esm-bundler.js";
export const VUE_FULL_ENTRY = "vue";

export type VueRuntimeEntry = { entry: string; fellBack: boolean };

export function resolveVueRuntimeEntry(resolve: (specifier: string) => string = (specifier) => require.resolve(specifier)): VueRuntimeEntry {
  try {
    return { entry: resolve(VUE_RUNTIME_ENTRY), fellBack: false };
  } catch {
    return { entry: resolve(VUE_FULL_ENTRY), fellBack: true };
  }
}

export function vueRuntimeFallbackWarning(used: string): string {
  return `\x1b[33m[resux] ${VUE_RUNTIME_ENTRY} could not be resolved, so islands fall back to ${used} and ship Vue's template compiler. Check the vue version this project installs.\x1b[0m`;
}

let warnedFallback = false;

export function resetVueRuntimeFallbackWarning(): void {
  warnedFallback = false;
}

export function vueRuntimeEntry(resolve?: (specifier: string) => string): string {
  const { entry, fellBack } = resolveVueRuntimeEntry(resolve);
  if (fellBack && !warnedFallback) {
    warnedFallback = true;
    console.warn(vueRuntimeFallbackWarning(entry));
  }
  return entry;
}

/**
 * The file the island builds alias `vue/server-renderer` to, when the island's SSR chunk is built.
 *
 * `require.resolve("vue/server-renderer")` answers with the CommonJS re-export of `@vue/server-renderer`. The sibling
 * ESM file points at the bundler build, which is the one an SSR chunk wants to contain: it is tree-shakeable and it
 * imports "vue" itself, so the alias above keeps one copy of the runtime in the chunk.
 */
export const VUE_SERVER_RENDERER_ENTRY = "vue/server-renderer";

export function vueServerRendererEntry(resolve: (specifier: string) => string = (specifier) => require.resolve(specifier)): string {
  const resolved = resolve(VUE_SERVER_RENDERER_ENTRY);
  const esm = path.join(path.dirname(resolved), "index.mjs");
  return existsSync(esm) ? esm : resolved;
}
