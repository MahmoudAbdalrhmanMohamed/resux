import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertSafeResuxUrl, fetchResuxGuardedUrl, ResuxMediaFetchError } from "../src/security/guarded-fetch.ts";
import {
  FontFetchError,
  RESUX_FONT_FETCH_POLICY,
  defaultFontFetcher,
  emitScannedFonts,
  type FontFetcher,
} from "../src/fonts/scan.ts";

// The font downloader checked the scheme of the URL it was handed and then followed whatever that URL redirected to,
// with `redirect: "follow"`: a 302 from a provider took the build to a loopback port or a link-local address, and the
// body was written into the app's public directory under a font name. These cases hold the downloader to the shared
// guard, one hop at a time.

const fontPolicy = { ...RESUX_FONT_FETCH_POLICY, protocols: [...RESUX_FONT_FETCH_POLICY.protocols] };

/** A public address, so the cases exercise the guard's decisions rather than this machine's DNS. */
const publicAddresses = async () => ["93.184.216.34"];

function response(status: number, headers: Record<string, string> = {}, body = ""): Response {
  return new Response(status === 204 ? null : body, { status, headers });
}

describe("the font downloader", () => {
  it("refuses a URL that is not https before it fetches anything", async () => {
    await expect(defaultFontFetcher("http://fonts.example/inter.woff2")).rejects.toThrow(
      /refusing to download a font over http: \(only https is allowed\)/,
    );
  });

  it("refuses a loopback name that was never granted the carve-out", async () => {
    // The font policy grants no carve-out at all, so a loopback name must be refused exactly like a loopback address.
    // It was not: `https://localhost/x.woff2` and `https://app.localhost/x.woff2` were allowed while
    // `https://127.0.0.1/x.woff2` was refused, because the shape check answered null for both a granted hop and a name
    // that still had to be resolved.
    const asked: string[] = [];
    const fetchImpl = (async (target: string) => {
      asked.push(target);
      return response(200, {}, "font");
    }) as unknown as typeof globalThis.fetch;

    for (const target of ["https://localhost/inter.woff2", "https://app.localhost/inter.woff2"]) {
      await expect(assertSafeResuxUrl(
        new URL(target),
        fontPolicy,
        async () => ["127.0.0.1"],
      )).rejects.toThrow(/local or private network target/);

      const error = await fetchResuxGuardedUrl(new URL(target), fontPolicy, {
        fetch: fetchImpl,
        resolveAddresses: async () => ["127.0.0.1"],
      }).then(() => null, (reason: unknown) => reason as Error);
      expect(error).toBeInstanceOf(ResuxMediaFetchError);
      expect(error?.message).toMatch(/local or private network target/);
    }
    expect(asked).toEqual([]);
  });

  it("refuses a private address on the first hop", async () => {
    for (const target of ["https://127.0.0.1/inter.woff2", "https://169.254.169.254/latest/meta-data/", "https://10.0.0.1/x"]) {
      await expect(assertSafeResuxUrl(new URL(target), fontPolicy)).rejects.toThrow(/local or private network target/);
    }
  });
});

describe("the guarded fetch under the font policy", () => {
  it("refuses a redirect out of https instead of following it, and never contacts the target", async () => {
    const asked: string[] = [];
    const fetchImpl = (async (target: URL) => {
      asked.push(target.href);
      return response(302, { location: "http://127.0.0.1:9/secret" });
    }) as unknown as typeof globalThis.fetch;

    const error = await fetchResuxGuardedUrl(new URL("https://fonts.example/inter.woff2"), fontPolicy, {
      fetch: fetchImpl,
      resolveAddresses: publicAddresses,
    }).then(() => null, (reason: unknown) => reason as Error);

    expect(error).toBeInstanceOf(ResuxMediaFetchError);
    expect(error?.message).toMatch(/Font must use https:, but the URL uses http:/);
    expect(asked).toEqual(["https://fonts.example/inter.woff2"]);
  });

  it("refuses a redirect to a private address on a later hop", async () => {
    const asked: string[] = [];
    const fetchImpl = (async (target: URL) => {
      asked.push(target.href);
      return response(302, { location: "https://127.0.0.1/inter.woff2" });
    }) as unknown as typeof globalThis.fetch;

    await expect(
      fetchResuxGuardedUrl(new URL("https://fonts.example/inter.woff2"), fontPolicy, { fetch: fetchImpl, resolveAddresses: publicAddresses }),
    ).rejects.toThrow(/local or private network target/);
    expect(asked).toEqual(["https://fonts.example/inter.woff2"]);
  });

  it("follows a redirect to another https host and names the URL that served the bytes", async () => {
    const fetchImpl = (async (target: URL) => {
      if (target.hostname === "fonts.example") {
        return response(302, { location: "https://cdn.example/inter.woff2" });
      }
      return response(200, { "content-type": "font/woff2" }, "WOFF2-BYTES");
    }) as unknown as typeof globalThis.fetch;

    const result = await fetchResuxGuardedUrl(new URL("https://fonts.example/inter.woff2"), fontPolicy, {
      fetch: fetchImpl,
      resolveAddresses: publicAddresses,
    });

    expect(result.finalUrl.href).toBe("https://cdn.example/inter.woff2");
    expect(Buffer.from(result.body ?? []).toString()).toBe("WOFF2-BYTES");
    expect(result.hops.map((hop) => hop.href)).toEqual([
      "https://fonts.example/inter.woff2",
      "https://cdn.example/inter.woff2",
    ]);
  });

  it("refuses a body over the font size cap", async () => {
    const fetchImpl = (async () => response(200, { "content-type": "font/woff2" }, "x".repeat(9 * 1024 * 1024))) as unknown as typeof globalThis.fetch;

    await expect(
      fetchResuxGuardedUrl(new URL("https://fonts.example/inter.woff2"), fontPolicy, { fetch: fetchImpl, resolveAddresses: publicAddresses }),
    ).rejects.toThrow(/Font exceeds the .* safety limit/);
  });
});

describe("the record of where a font came from", () => {
  it("names the URL that served the bytes, not the one that was asked for", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-font-record-"));
    const fetchFont: FontFetcher = async (url) => ({
      bytes: url.endsWith(".txt") ? Buffer.from("SIL Open Font License") : Buffer.from("WOFF2-BYTES"),
      finalUrl: url.endsWith(".txt") ? url : "https://cdn.example/served/inter.woff2",
    });

    await emitScannedFonts({
      rootDir: root,
      families: [{ family: "Inter", declarations: [{ file: "pages/index.vue", line: 3 }] }],
      resolve: async () => ({
        provider: "google",
        faces: [{
          src: [{ url: "https://fonts.example/inter.woff2", format: "woff2" }],
          weight: "400",
          style: "normal",
          display: "swap",
        }],
      }),
      fingerprint: "google",
      version: "1",
      request: { weights: ["400"], styles: ["normal"], subsets: ["latin"] },
      fetchFont,
    });

    const manifest = JSON.parse(await readFile(path.join(root, "public/_resux/fonts/fonts.json"), "utf8"));
    expect(manifest.families[0].sources).toEqual(["https://cdn.example/served/inter.woff2"]);
  });
});
