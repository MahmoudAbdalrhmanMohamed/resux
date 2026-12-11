import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanComponents } from "../src/halal-core/scanner/scanComponents.js";
import { scanMetadata } from "../src/halal-core/scanner/scanMetadata.js";

// A project input the scanner can see and cannot read is a broken project, not a project with nothing in it. Swallowed,
// it makes the rules that read it judge nothing and the build pass. Both shapes here fail the same way on every
// platform: a file where a directory belongs (ENOTDIR) and a directory where a file belongs (EISDIR).

async function project(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-scan-"));
}

describe("a scan input that exists and cannot be read", () => {
  it("names the components directory when it cannot be listed", async () => {
    const root = await project();
    await writeFile(path.join(root, "components"), "not a directory\n");

    expect(() => scanComponents(root)).toThrow(/Cannot scan the components directory at .*components:/);
  });

  it("names the metadata file when it cannot be read", async () => {
    const root = await project();
    await mkdir(path.join(root, "resux.config.ts"), { recursive: true });

    expect(() => scanMetadata(root)).toThrow(/Cannot scan resux\.config\.ts:/);
  });
});
