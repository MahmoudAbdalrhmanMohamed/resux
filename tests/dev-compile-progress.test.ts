import { describe, expect, it } from "vitest";
import { describeCompileEnd, describeCompileStart } from "../src/dev-compile-progress.ts";
import { announcedDevServerUrl } from "./helpers/dev-server-url.ts";

// `resux dev` prints a start line and a completion line for the first compile, and a completion line for every rebuild,
// so a request waiting behind a build is visible in the terminal. The lines share the child's output stream with the
// announcement the dev-server tests parse, so this file pins what the lines say and documents that sharing.
//
// What it does not pin: a guard that a compile line could never be read as an announcement. The parser is anchored on the
// phrase "Resux dev server running at <url>", so a compile line carrying a bare url would pass through it untouched and
// this test would still pass. The property here is narrower and true: these lines carry no announcement phrase.

describe("the dev server's compile lines", () => {
  it("says when a compile starts", () => {
    expect(describeCompileStart()).toBe("[resux] compiling...");
  });

  it("says how long a compile took when it succeeds", () => {
    expect(describeCompileEnd({ durationMs: 1430 })).toBe("[resux] compiled in 1.4s");
    expect(describeCompileEnd({ durationMs: 90 })).toBe("[resux] compiled in 0.1s");
    expect(describeCompileEnd({ durationMs: 12_000 })).toBe("[resux] compiled in 12.0s");
  });

  it("names the first line of the error when a compile fails", () => {
    const error = new Error("Unexpected token in pages/index.vue\n  at transform (compiler/index.ts:1:2)");
    expect(describeCompileEnd({ durationMs: 2500, error })).toBe(
      "[resux] compile failed after 2.5s: Unexpected token in pages/index.vue",
    );
  });

  it("reports a thrown value that is not an Error", () => {
    expect(describeCompileEnd({ durationMs: 400, error: "the compiler refused" })).toBe(
      "[resux] compile failed after 0.4s: the compiler refused",
    );
  });

  it("carries no announcement phrase, so the parser leaves a compile line alone", () => {
    const lines = [
      describeCompileStart(),
      describeCompileEnd({ durationMs: 1000 }),
      describeCompileEnd({ durationMs: 1000, error: new Error("boom") }),
    ];
    for (const line of lines) {
      expect(announcedDevServerUrl(`Port 40501 is busy, using 40502 instead.\n${line}\n`)).toBeNull();
    }
  });

  it("leaves the announcement readable when it follows a compile line", () => {
    const output = `${describeCompileStart()}\n${describeCompileEnd({ durationMs: 1000 })}\nResux dev server running at http://[::]:40502\n`;
    expect(announcedDevServerUrl(output)).toBe("http://127.0.0.1:40502");
  });
});
