import { describe, expect, it, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { scanBuiltOutputParts } from "../src/halal-core/scanner/scanBuiltOutput.js";

// The built-output scan prepares each file's text before the analyzers see it. That preparation overflowed on deeply
// nested input, and the caller got a bare "Maximum call stack size exceeded" with no file named. The file is the one
// thing the operator needs to act, so a filter that cannot prepare a file now says which file.
const roots: string[] = [];

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-filter-failure-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a file whose text the filter cannot prepare", () => {
  it("names the file when a filter throws", async () => {
    const root = await project();
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");

    const filter = (): string => {
      throw new RangeError("Maximum call stack size exceeded");
    };

    expect(() => scanContentFiles(root, root, new Set(), new Map(), undefined, undefined, filter)).toThrow(
      /Cannot scan pages[/\\]page\.vue: the text could not be prepared for the scan \(Maximum call stack size exceeded\)/,
    );
  }, 30_000);

  it("names the file when the built-output filter overflows on deeply nested input", async () => {
    const root = await project();
    const server = path.join(root, ".output", "server");
    await mkdir(server, { recursive: true });
    // The same shape that overflows the analyzer: thousands of nested calls in one expression.
    await writeFile(path.join(server, "index.mjs"), "render(" + "(".repeat(5000) + "'a'" + ")".repeat(5000) + ")\n");

    expect(() => scanBuiltOutputParts(root)).toThrow(
      /Cannot scan .*server[/\\]index\.mjs: the text could not be prepared for the scan/,
    );
  }, 30_000);
});
