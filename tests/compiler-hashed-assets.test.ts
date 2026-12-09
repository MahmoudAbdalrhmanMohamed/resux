import { describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectEmittedAssetNames, findUnhashedClientAssets } from "../src/compiler/hashed-assets.js";

async function assetsDir(files: string[]): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-hashed-assets-"));
  for (const file of files) {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), "x");
  }
  return dir;
}

describe("hashed client assets", () => {
  it("accepts bundler-emitted files whose names carry an 8-character hash, including - and _ in the hash", async () => {
    const dir = await assetsDir(["StyledIsland-gah1-khz.css", "logo-Ab_3dEf9.svg", "fonts/inter-Zx81QwEr.woff2"]);
    const emitted = ["assets/StyledIsland-gah1-khz.css", "assets/logo-Ab_3dEf9.svg", "assets/fonts/inter-Zx81QwEr.woff2"];
    expect(await findUnhashedClientAssets(dir, emitted)).toEqual([]);
  });

  it("reports a file with no hash in its name", async () => {
    const dir = await assetsDir(["StyledIsland-gah1-khz.css", "main.css"]);
    const bad = await findUnhashedClientAssets(dir, ["assets/StyledIsland-gah1-khz.css", "assets/main.css"]);
    expect(bad).toEqual(["main.css"]);
  });

  it("reports a file that only looks hashed because it was not emitted by the bundler", async () => {
    const dir = await assetsDir(["StyledIsland-gah1-khz.css", "bg-gradient.css"]);
    const bad = await findUnhashedClientAssets(dir, ["assets/StyledIsland-gah1-khz.css"]);
    expect(bad).toEqual(["bg-gradient.css"]);
  });

  it("treats a directory that does not exist as nothing to check", async () => {
    const dir = path.join(await mkdtemp(path.join(os.tmpdir(), "resux-hashed-assets-")), "no-client-assets");
    expect(await findUnhashedClientAssets(dir, [])).toEqual([]);
  });

  it("fails when the assets path is a file rather than a directory", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "resux-hashed-assets-"));
    const file = path.join(dir, "not-a-directory");
    await writeFile(file, "x");
    await expect(findUnhashedClientAssets(file, [])).rejects.toThrow(/could not read/);
  });

  // Root ignores file modes, and Windows has none, so the mode-based case only means something as a normal user.
  const canMakeUnreadable = process.platform !== "win32" && (process.getuid?.() ?? 0) !== 0;

  it.skipIf(!canMakeUnreadable)("refuses to pass a subtree it cannot read instead of skipping it", async () => {
    const dir = await assetsDir(["StyledIsland-gah1-khz.css", "nested/Inner-Zx81QwEr.css"]);
    const locked = path.join(dir, "nested");
    await chmod(locked, 0o000);
    try {
      await expect(
        findUnhashedClientAssets(dir, ["assets/StyledIsland-gah1-khz.css", "assets/nested/Inner-Zx81QwEr.css"]),
      ).rejects.toThrow(/could not read nested/);
    } finally {
      await chmod(locked, 0o755);
    }
  });

  it("reads asset names out of one or several bundler results", () => {
    const result = [{ output: [{ type: "asset", fileName: "assets/a-12345678.css" }, { type: "chunk", fileName: "chunks/c-12345678.mjs" }] }];
    expect(collectEmittedAssetNames(result)).toEqual(["assets/a-12345678.css"]);
    expect(collectEmittedAssetNames({ output: [{ type: "asset", fileName: "assets/b-87654321.css" }] })).toEqual(["assets/b-87654321.css"]);
    expect(collectEmittedAssetNames(undefined)).toEqual([]);
  });
});
