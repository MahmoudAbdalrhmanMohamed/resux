import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The announcement rests on one sentence: a server-rendered page ships no client JavaScript until it has client work.
// It is stated in the README and on the resume-first page, and the two said different things once already. The rule
// below is the part a reader acts on - a client plugin counts on every page, and a `.server.ts` name is how a project
// keeps its pages script-free - so both files have to carry it, word for word the same.

const START = "Server-rendered pages ship no client JavaScript unless the page has client work:";
const END = "or move the client work into the page that needs it.";

const files = {
  readme: path.resolve(import.meta.dirname, "../README.md"),
  resumeFirst: path.resolve(import.meta.dirname, "../docs/resume-first.md"),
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
