// The negotiation itself: which precompressed copy a request is answered with, and when it gets none. The server that
// uses it is asserted in the template check (scripts/test-templates.mjs), which is where a built app and a running
// `resux start` exist - this file installs nothing, because Production Quality Gates runs it and a required check must
// not depend on the live registry.

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acceptsEncoding } from "../src/cli.ts";
import { precompressedStaticAsset } from "../src/server/runtime.ts";

// `resux build` writes .br and .gz copies of the public files next to them in .output/public, which is the tree Nitro's
// own server serves, and that server answers a request that accepts brotli with the copy and Content-Encoding: br. The
// CLI's production server reads the plain files from different trees - .resux/client for /__resux/**, the app's public/
// for everything else - so before this it sent the runtime chunk as 185,878 B where a deploy sent 50,468. The copies are
// found through the built public tree; what is pinned here is the choice between them.

describe("choosing a precompressed copy", () => {
  it("takes brotli before gzip, and only what the client asked for", () => {
    expect(acceptsEncoding("gzip, deflate, br", "br")).toBe(true);
    expect(acceptsEncoding("gzip, deflate", "br")).toBe(false);
    expect(acceptsEncoding("gzip, deflate", "gzip")).toBe(true);
    expect(acceptsEncoding(undefined, "br")).toBe(false);
    expect(acceptsEncoding("", "br")).toBe(false);
  });

  it("refuses an encoding the client gave a quality of zero, and reads the one it gave above zero", () => {
    expect(acceptsEncoding("br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0, gzip;q=1", "gzip")).toBe(true);
    expect(acceptsEncoding("br;q=0.5", "br")).toBe(true);
    expect(acceptsEncoding("br; q=0.000", "br")).toBe(false);
    expect(acceptsEncoding("*", "br")).toBe(true);
    expect(acceptsEncoding("*;q=0, gzip", "br")).toBe(false);
  });

  it("lets the wildcard speak only for encodings the header does not name", () => {
    // RFC 9110 12.5.3: `*` matches the encodings that are not named. "Not brotli, anything else" must not be handed
    // brotli, which is a body that client cannot decode.
    expect(acceptsEncoding("br;q=0, *", "br")).toBe(false);
    expect(acceptsEncoding("br;q=0, *", "gzip")).toBe(true);
    expect(acceptsEncoding("*, br;q=0", "br")).toBe(false);
    expect(acceptsEncoding("*, br;q=0", "gzip")).toBe(true);
  });

  it("takes the highest quality the client offers rather than always brotli", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-precompressed-quality-"));
    try {
      await mkdir(path.join(root, "public"), { recursive: true });
      await writeFile(path.join(root, "public", "a.css"), "a{}", "utf8");
      await writeFile(path.join(root, "public", "a.css.br"), "brotli", "utf8");
      await writeFile(path.join(root, "public", "a.css.gz"), "gzip", "utf8");

      const preferGzip = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "gzip;q=1, br;q=0.5", undefined);
      expect(preferGzip?.encoding).toBe("gzip");
      const preferBrotli = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=1, gzip;q=0.5", undefined);
      expect(preferBrotli?.encoding).toBe("br");
      // A tie goes to brotli, the smaller copy.
      const tie = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=0.5, gzip;q=0.5", undefined);
      expect(tie?.encoding).toBe("br");
      // And a client that refuses both gets nothing, so the plain file is served.
      const refused = await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br;q=0, gzip;q=0", undefined);
      expect(refused).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("answers a ranged request with nothing, and stays inside the built public tree", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-precompressed-unit-"));
    try {
      await mkdir(path.join(root, "public"), { recursive: true });
      await writeFile(path.join(root, "public", "a.css"), "a{}", "utf8");
      await writeFile(path.join(root, "public", "a.css.br"), "brotli", "utf8");
      await writeFile(path.join(root, "secret.txt.br"), "outside", "utf8");

      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br", undefined)).toEqual({
        file: path.join(root, "public", "a.css.br"),
        encoding: "br",
      });
      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "br", "bytes=0-3")).toBeNull();
      expect(await precompressedStaticAsset(path.join(root, "public"), "/a.css", "gzip", undefined)).toBeNull();
      expect(await precompressedStaticAsset(path.join(root, "public"), "/../secret.txt", "br", undefined)).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
