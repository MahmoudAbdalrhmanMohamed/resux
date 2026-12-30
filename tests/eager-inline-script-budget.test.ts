import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { getResumeFailureWatchSource } from "../src/runtime/resume.js";

// The interaction bootstrap has been budgeted since 2026-12-19, and the script an eager page carries before its
// runtime module was not budgeted at all - so the eager path could grow a byte at a time with nothing to answer for it,
// on the pages where the script is the only thing standing between a click and a full document load.
//
// The ruler is the string the document carries: getResumeFailureWatchSource() is evaluated inline, so its byte length
// is what the browser parses before the module arrives. Raw and gzip are both budgeted, because raw is what the parser
// reads and gzip is what a visitor downloads.

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the inline script an eager page serves before its runtime", () => {
  it("stays inside the cap the budget file states, on the string a document carries", async () => {
    const source = getResumeFailureWatchSource();
    const raw = Buffer.byteLength(source);
    const gzip = gzipSync(source).byteLength;
    const budgets = JSON.parse(await readFile(path.join(rootDir, "perf-budgets.json"), "utf8"));

    expect(raw, "raw bytes of the eager inline script").toBeLessThanOrEqual(budgets.eagerInlineScriptRawBytes);
    expect(gzip, "gzipped bytes of the eager inline script").toBeLessThanOrEqual(budgets.eagerInlineScriptGzipBytes);
    // The cap is a decision, not a derived value: if this fails the change grew the script past its room, and the
    // answer is either a smaller change or a raise written down here with a measurement behind it.
    expect(budgets.eagerInlineScriptRawBytes).toBe(1638);
    expect(budgets.eagerInlineScriptGzipBytes).toBe(739);
  });

  it("is the whole script an eager page carries, not the interaction bootstrap's copy", () => {
    const source = getResumeFailureWatchSource();
    // The marker the runtime replaces, the failure watch, and the hold itself. If one of these stops being in the
    // string, the ruler is measuring something smaller than what a page serves.
    expect(source).toContain('dataset.rxResume="pending"');
    expect(source).toContain('addEventListener("error"');
    expect(source).toContain("__RESUX_HANDLE_CLICK__");
  });
});
