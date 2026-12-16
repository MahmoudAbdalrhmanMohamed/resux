import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import {
  collectH3ExportNames,
  resetUnsupportedHelperWarnings,
  warnUnsupportedHelperGlobals,
} from "../src/compiler/serverHelperDiagnostics.js";

const PROVIDED = [
  "defineEventHandler",
  "eventHandler",
  "readBody",
  "getQuery",
  "setHeader",
  "getRouterParam",
  "setResponseStatus",
  "createError",
];

const h3Names = collectH3ExportNames(process.cwd());

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetUnsupportedHelperWarnings();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

function warnFor(source: string, declared: string[] = [], file = "/app/server/api/thing.ts"): string[] {
  warnUnsupportedHelperGlobals({
    file,
    source,
    provided: PROVIDED,
    declared: new Set(declared),
    h3Names,
  });
  return warn.mock.calls.map((call) => String(call[0]));
}

describe("server handler helper diagnostics", () => {
  it("reads the candidate set from h3 itself", () => {
    expect(h3Names.size).toBeGreaterThan(50);
    expect(h3Names.has("getHeader")).toBe(true);
    expect(h3Names.has("sendRedirect")).toBe(true);
    expect(h3Names.has("getQuery")).toBe(true);
  });

  // An install that keeps h3 out of the app root - pnpm's store, a strict installer - used to leave the candidate set
  // empty, and an empty set turns the whole diagnostic off without a word. The framework's own h3 answers instead.
  it("still finds h3's exports when the app root cannot resolve them", () => {
    const rootWithoutH3 = path.join(os.tmpdir(), `resux-no-h3-${process.pid}-${Date.now()}`);

    const names = collectH3ExportNames(rootWithoutH3);

    expect(names.size).toBeGreaterThan(50);
    expect(names.has("getHeader")).toBe(true);
  });

  // Both branches of that fallback read h3 through a CommonJS require: the app root's copy first, then the framework's
  // own. That works while h3 ships a require condition. An ESM-only h3 would make both throw, the candidate set would
  // come back empty, and this diagnostic would switch itself off in silence - the failure the fallback exists to
  // prevent. This case goes red on the day h3 can no longer be read that way, so the suite says so when the assumption
  // breaks instead of the diagnostic dying quietly later.
  it("can still read h3 through a CommonJS require, which the fallback depends on", () => {
    const requireFromFramework = createRequire(import.meta.url);

    const h3 = requireFromFramework("h3") as Record<string, unknown>;

    expect(Object.keys(h3).length).toBeGreaterThan(50);
    expect(typeof h3.getHeader).toBe("function");
  });

  it("warns once for an h3 helper Resux does not provide", () => {
    const messages = warnFor("export default defineEventHandler((event) => getHeader(event, 'x'))");

    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('"getHeader"');
    expect(messages[0]).toContain("server/api/thing.ts");
    expect(messages[0]).toContain('h3 provides "getHeader" but Resux does not');
    expect(messages[0]).toContain("readBody");
  });

  it("warns once per file per identifier", () => {
    const first = warnFor("export default defineEventHandler((event) => sendRedirect(event, '/x'))");
    warn.mockClear();
    const messages = warnFor("export default defineEventHandler((event) => sendRedirect(event, '/x'))");

    expect(first).toHaveLength(1);

    expect(messages).toHaveLength(0);
  });

  it("stays silent for the globals Resux provides", () => {
    const messages = warnFor(
      "export default defineEventHandler((event) => ({ q: getQuery(event), id: getRouterParam(event, 'id') }))"
    );

    expect(messages).toHaveLength(0);
  });

  it("stays silent for a name the file declares itself", () => {
    const messages = warnFor(
      "import { getHeader } from './headers.js';\nexport default defineEventHandler((event) => getHeader(event, 'x'))",
      ["getHeader"]
    );

    expect(messages).toHaveLength(0);
  });

  it("stays silent for a plain typo'd local variable", () => {
    const messages = warnFor("export default defineEventHandler((event) => getUsre(event))");

    expect(messages).toHaveLength(0);
  });
});
