import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as entryRoot from "../src/index.js";
import * as entryNitroConfig from "../src/nitro-config.js";
import * as entryVueRuntime from "../src/vue-runtime.js";
import * as entryVueServerRenderer from "../src/vue-server-renderer.js";
import * as entryNode from "../src/node.js";
import * as entryGlobals from "../src/globals.js";
import * as entryRuntime from "../src/runtime/index.js";
import * as entryRuntimeCore from "../src/runtime/core.js";
import * as entryRuntimeRouter from "../src/runtime/router.js";
import * as entryRuntimeReactivity from "../src/runtime/reactivity.js";
import * as entryRuntimeResume from "../src/runtime/resume.js";
import * as entryRuntimeResumeCsp from "../src/runtime/resume-csp.js";
import * as entryRuntimeSnapshotCsp from "../src/runtime/snapshot-csp.js";
import * as entryRuntimeStreaming from "../src/runtime/streaming.js";
import * as entryReactivity from "../src/reactivity/index.js";
// The published `./compiler` entry is the adapter: scripts/prepare-compiler-entry.mjs installs the built
// adapter as dist/compiler/index.* at build time. Importing src/compiler/index.ts here would test a module users
// never load, and would report the adapter's re-exports as missing.
import * as entryCompiler from "../src/compiler/adapter.js";
import * as entryBuild from "../src/build/index.js";
import * as entryCreate from "../src/create.js";
import * as entryI18n from "../src/i18n/index.js";
import * as entrySeo from "../src/seo/index.js";
import * as entryGeo from "../src/geo/index.js";
import * as entryAeo from "../src/aeo/index.js";
import * as entryUi from "../src/ui/index.js";
import * as entryIcons from "../src/icons/index.js";
import * as entryFonts from "../src/fonts/index.js";
import * as entryTheme from "../src/theme/index.js";
import * as entryKit from "../src/kit/index.js";
import * as entryCore from "../src/core/index.js";
import * as entryHalal from "../src/halal-core/index.js";


// Every export a project can import is either documented public API or framework internal, and the two cannot drift:
//
// - a new export that is in neither list fails here, so adding one means saying which it is;
// - an internal name must carry `@internal` on its declaration, so the signal is in the code an editor shows;
// - a public name must not carry `@internal`, so the list and the code cannot disagree;
// - a listed name that is no longer exported fails here, so the list cannot rot.
//
// The list is `public-api.json` at the package root. The doc site's parity job compares its `public` names against the
// documentation; this test only owns the package side of the contract.

const root = process.cwd();
const srcRoot = path.join(root, "src");
const contract = JSON.parse(readFileSync(path.join(root, "public-api.json"), "utf8")) as {
  entries: Record<string, { public: string[]; internal: string[] }>;
};
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  exports: Record<string, unknown>;
};


/** The exports of each published entry, imported from the source module a project's install resolves to. */
const modules: Record<string, Record<string, unknown>> = {
  ".": entryRoot,
  "./nitro-config": entryNitroConfig,
  "./vue-runtime": entryVueRuntime,
  "./vue-server-renderer": entryVueServerRenderer,
  "./node": entryNode,
  "./globals": entryGlobals,
  "./runtime": entryRuntime,
  "./runtime/core": entryRuntimeCore,
  "./runtime/router": entryRuntimeRouter,
  "./runtime/reactivity": entryRuntimeReactivity,
  "./runtime/resume": entryRuntimeResume,
  "./runtime/resume-csp": entryRuntimeResumeCsp,
  "./runtime/snapshot-csp": entryRuntimeSnapshotCsp,
  "./runtime/streaming": entryRuntimeStreaming,
  "./reactivity": entryReactivity,
  "./compiler": entryCompiler,
  "./build": entryBuild,
  "./create": entryCreate,
  "./i18n": entryI18n,
  "./seo": entrySeo,
  "./geo": entryGeo,
  "./aeo": entryAeo,
  "./ui": entryUi,
  "./icons": entryIcons,
  "./fonts": entryFonts,
  "./theme": entryTheme,
  "./kit": entryKit,
  "./core": entryCore,
  "./halal": entryHalal
};

function exportTargets(value: unknown, targets: string[] = []): string[] {
  if (typeof value === "string") {
    targets.push(value);
    return targets;
  }
  if (Array.isArray(value)) {
    for (const entry of value) exportTargets(entry, targets);
    return targets;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) exportTargets(entry, targets);
  }
  return targets;
}

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, files);
    else if (name.endsWith(".ts") && !name.endsWith(".d.ts")) files.push(full);
  }
  return files;
}

const allSource = sourceFiles(srcRoot).map((file) => readFileSync(file, "utf8"));

/** Whether the declaration of `name` carries `@internal` in the JSDoc attached to it. */
function hasInternalMarker(name: string): boolean {
  const declaration = new RegExp(
    `(?:^|\\n)[ \\t]*(?:export\\s+)?(?:declare\\s+)?(?:async\\s+)?` +
      `(?:function|const|let|var|class|interface|type|enum)\\s+${name}\\b`,
  );
  for (const text of allSource) {
    const match = declaration.exec(text);
    if (!match) continue;
    const before = text.slice(0, match.index + 1).trimEnd();
    if (!before.endsWith("*/")) continue;
    const start = before.lastIndexOf("/**");
    if (start >= 0 && before.slice(start).includes("@internal")) return true;
  }
  return false;
}

const entries = Object.keys(pkg.exports).filter((entry) => entry !== "./package.json");

describe("public API contract", () => {
  it("lists every entry point the package publishes", () => {
    for (const entry of entries) {
      expect(contract.entries[entry], `public-api.json has no section for ${entry}`).toBeTruthy();
    }
    for (const entry of Object.keys(contract.entries)) {
      expect(entries, `public-api.json lists ${entry}, which package.json does not export`).toContain(entry);
    }
  });

  it("classifies every runtime export as documented public API or internal", async () => {
    const unclassified: string[] = [];
    for (const entry of entries) {
      const module = modules[entry] ?? {};
      const section = contract.entries[entry];
      for (const name of Object.keys(module)) {
        if (name === "default" || name === "__esModule") continue;
        // One named exception, and it is named rather than general: ./vue-server-renderer re-exports vue/server-renderer,
        // which is CommonJS, so Node adds its "module.exports" interop key to that namespace. It is not an export a
        // caller writes. Any other unclassified name, on any entry, is still a failure.
        if (entry === "./vue-server-renderer" && name === "module.exports") continue;
        if (!section.public.includes(name) && !section.internal.includes(name)) unclassified.push(`${entry} ${name}`);
      }
    }
    expect(
      unclassified,
      "these exports are in neither public-api.json list: document them (public) or mark them internal",
    ).toEqual([]);
  });

  it("marks every internal export with @internal and keeps public exports unmarked", () => {
    const missingMarker: string[] = [];
    const markedButPublic: string[] = [];
    for (const [entry, section] of Object.entries(contract.entries)) {
      for (const name of section.internal) {
        if (!hasInternalMarker(name)) missingMarker.push(`${entry} ${name}`);
      }
      for (const name of section.public) {
        if (hasInternalMarker(name)) markedButPublic.push(`${entry} ${name}`);
      }
    }
    expect(missingMarker, "internal exports must carry @internal on their declaration").toEqual([]);
    expect(markedButPublic, "a public export must not be marked @internal; move it to the internal list instead").toEqual([]);
  });

  it("keeps the list free of names the package no longer exports", async () => {
    const stale: string[] = [];
    for (const [entry, section] of Object.entries(contract.entries)) {
      const module = modules[entry] ?? {};
      const exported = new Set(Object.keys(module));
      for (const name of [...section.public, ...section.internal]) {
        if (!exported.has(name)) stale.push(`${entry} ${name}`);
      }
    }
    expect(stale, "public-api.json lists names that are no longer exported").toEqual([]);
  });
});
