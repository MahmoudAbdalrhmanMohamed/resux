import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string | Buffer>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-types-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const files = (root: string) => [...new Set(scanContentFiles(root, root).map((entry) => entry.file))].sort();

describe("Halal Core scanned file types", () => {
  it.each([".php", ".py", ".ini", ".mdx", ".po", ".properties", ".twig", ".env", ".conf"])(
    "scans %s files as text",
    async (ext) => {
      const root = await project({ [`public/extra${ext}`]: "poker night" });
      expect(files(root)).toEqual([`public/extra${ext}`]);
    },
  );

  it("scans extensionless files as text", async () => {
    const root = await project({ "public/NOTICE": "poker night", "LICENSE": "the license text" });
    expect(files(root)).toEqual(["LICENSE", "public/NOTICE"]);
  });

  it("decides binary by content, not by extension", async () => {
    const root = await project({
      // Text content behind a binary-sounding name is scanned.
      "public/readme.bin": "poker night",
      // Binary content behind a text-sounding name without a known extension is skipped.
      "public/data.dat": Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x70, 0x6f, 0x6b, 0x65, 0x72]),
      "public/blob.dat": Buffer.from([0x61, 0x00, 0x62, 0x63]),
    });
    expect(files(root)).toEqual(["public/readme.bin"]);
  });

  it("skips images, fonts, archives and other binary files", async () => {
    const root = await project({
      "public/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "public/photo.jpg": Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      "public/anim.gif": Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
      "public/font.woff": Buffer.from([0x77, 0x4f, 0x46, 0x46]),
      "public/font.woff2": Buffer.from([0x77, 0x4f, 0x46, 0x32]),
      "public/otf.otf": Buffer.from([0x4f, 0x74, 0x74, 0x4f]),
      "public/pack.zip": Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      "public/pack.gz": Buffer.from([0x1f, 0x8b, 0x08]),
      "public/sound.wav": Buffer.from([0x52, 0x49, 0x46, 0x46]),
      "public/icon.ico": Buffer.from([0x00, 0x00, 0x01, 0x00]),
      "public/video.mp4": Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
      "pages/index.vue": "ok",
    });
    expect(files(root)).toEqual(["pages/index.vue"]);
  });

  it("finds a blocked word in a file type the scanner used to skip", async () => {
    const root = await project({ "public/page.php": "<?php echo 'casino';" });
    const text = scanContentFiles(root, root).map((entry) => entry.text).join("\n");
    expect(text).toContain("casino");
  });

  it("still skips package-lock.json and treats an empty unknown file as text", async () => {
    const root = await project({ "package-lock.json": "casino", "public/empty.dat": "" });
    expect(files(root)).toEqual(["public/empty.dat"]);
  });
});
