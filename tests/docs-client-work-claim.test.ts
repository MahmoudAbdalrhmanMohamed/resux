import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The announcement rests on one sentence: a server-rendered page ships no client JavaScript until it has client work.
// It is stated in the README and on the resume-first page, and the two said different things once already. The rule
// below is the part a reader acts on - a client plugin counts on every page, and a `.server.ts` name is how a project
// keeps its pages script-free - so both files have to carry it, word for word the same.

const START = "A page with no client work requests no JavaScript.";
const END = "or move the client work into the page that needs it.";

const files = {
  readme: path.resolve(import.meta.dirname, "../README.md"),
  resumeFirst: path.resolve(import.meta.dirname, "../docs/resume-first.md"),
  scaffolder: path.resolve(import.meta.dirname, "../packages/create-resuxjs/README.md"),
};

function claim(markdown: string): string | null {
  const start = markdown.indexOf(START);
  const end = markdown.indexOf(END, start);
  if (start === -1 || end === -1) {
    return null;
  }
  return markdown.slice(start, end + END.length).replace(/\s+/g, " ").trim();
}

describe("the resume-first claim", () => {
  it("is in the README", async () => {
    const readme = await readFile(files.readme, "utf8");
    const text = claim(readme);
    expect(text).not.toBeNull();
    expect(text).toContain("`.server.ts`");
    expect(text).toContain("client plugin");
  });

  it("is on the resume-first page in the same words", async () => {
    const [readme, resumeFirst] = await Promise.all([
      readFile(files.readme, "utf8"),
      readFile(files.resumeFirst, "utf8"),
    ]);
    expect(claim(resumeFirst)).not.toBeNull();
    expect(claim(resumeFirst)).toBe(claim(readme));
  });
});

// `full` is the one starter that is not resume-first: it ships the client-plugin example and its island is immediate,
// so it fetches the runtime at load. The number in the sentence will drift and is not what this pins; what it pins is
// that the exception is stated at all, in the same words, where a reader choosing a template looks for it.

// The sentence now names each starter's own trigger: `default`'s island loads when it is visible, `minimal` loads
// nothing until the first interaction. The end anchor is the last clause of that sentence, so the span still covers the
// whole claim and the two files still have to carry it word for word.
const FULL_START = "`full` is the exception to the resume-first startup:";
const FULL_END = "and a feature that writes a client plugin (`package-compatibility` does) fetches the runtime at load.";

function fullTemplateClaim(markdown: string): string | null {
  const start = markdown.indexOf(FULL_START);
  const end = markdown.indexOf(FULL_END, start);
  if (start === -1 || end === -1) {
    return null;
  }
  return markdown.slice(start, end + FULL_END.length).replace(/\s+/g, " ").trim();
}

describe("the full template's startup", () => {
  it("is stated in the README and on the scaffolder's full row, in the same words", async () => {
    const [readme, scaffolder] = await Promise.all([
      readFile(files.readme, "utf8"),
      readFile(files.scaffolder, "utf8"),
    ]);

    expect(fullTemplateClaim(readme)).not.toBeNull();
    expect(fullTemplateClaim(scaffolder)).not.toBeNull();
    expect(fullTemplateClaim(scaffolder)).toBe(fullTemplateClaim(readme));
  });
});

// The README is also the npm package page, where a relative link resolves against the registry's page and goes
// nowhere. Every link in it is absolute, so the same text works in both places.

describe("the README's links", () => {
  it("are all absolute", async () => {
    const readme = await readFile(files.readme, "utf8");
    const targets = [...readme.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((target) => !target.startsWith("https://") && !target.startsWith("#"))).toEqual([]);
  });
});
