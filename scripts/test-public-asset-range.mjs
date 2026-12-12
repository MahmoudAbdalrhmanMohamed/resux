// Proves that a ranged request for a public file is answered with identity bytes, and that a request without a Range
// header is exactly what nitro served before the plugin existed.
//
// The dangerous case is the compressed one. The build writes .br and .gz copies of compressible public files and nitro
// negotiates them by Accept-Encoding, so a range answered out of a compressed copy would hand a media element a slice
// of a gzip stream: the player would seek into bytes that are not the file. The unit tests hand the helper a .txt and
// prove the helper; only a built app proves that a file the build actually compressed comes back as identity bytes on
// a ranged request. That is why this script builds two apps: one with the plugin registered, and one without it, so
// the difference is the plugin rather than the fixture.
//
// Needs `npm run build` first, like every browser check: the harness packs `dist`.
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { componentFixtureFiles } from "./browser-fixtures.mjs";
import { startBrowserApp } from "./browser-harness.mjs";

// Compressible text, big enough that the build's compression is worth doing and the gzip copy is clearly smaller.
const notes = Array.from({ length: 120 }, (_, index) => `line ${index} of the fixture notes, compressible text.`).join("\n");
const identity = Buffer.from(notes, "utf8");
const assets = { "public/fixtures/clip.mp4": "tests/fixtures/media/clip.mp4" };
const files = { ...componentFixtureFiles, "public/fixtures/notes.txt": notes };

let failed = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`[range] ok      ${label}`);
    return;
  }
  failed += 1;
  console.error(`[range] failed  ${label}: ${detail}`);
}

/** One raw request, so nothing decompresses the body before it is compared. */
function fetchRaw(port, path, headers) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers, method: "GET" }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({
        status: res.statusCode,
        contentEncoding: res.headers["content-encoding"] ?? null,
        contentRange: res.headers["content-range"] ?? null,
        acceptRanges: res.headers["accept-ranges"] ?? null,
        body: Buffer.concat(chunks),
      }));
    });
    req.on("error", reject);
    req.end();
  });
}

let withPlugin;
let withoutPlugin;
try {
  withPlugin = await startBrowserApp(files, "bc-plain", { assets });
  const plain = await fetchRaw(withPlugin.port, "/fixtures/notes.txt", { "accept-encoding": "gzip" });
  const ranged = await fetchRaw(withPlugin.port, "/fixtures/notes.txt", { "accept-encoding": "gzip", range: "bytes=0-99" });
  await withPlugin.close(false);
  withPlugin = undefined;

  const template = readFileSync("templates/default/nitro.config.ts", "utf8");
  // The whole plugins line goes, whatever shape it has: the control app must not register the range plugin.
  const registration = template.match(/^ {2}plugins: .*$/m)?.[0];
  if (!registration) throw new Error("the template has no plugins line to remove, so the control app would still register the plugin");
  const unregistered = template.replace(registration, "  plugins: [],");
  withoutPlugin = await startBrowserApp({ ...files, "nitro.config.ts": unregistered }, "bc-plain", { assets });
  const controlPlain = await fetchRaw(withoutPlugin.port, "/fixtures/notes.txt", { "accept-encoding": "gzip" });
  const controlRanged = await fetchRaw(withoutPlugin.port, "/fixtures/notes.txt", { "accept-encoding": "gzip", range: "bytes=0-99" });
  await withoutPlugin.close(false);
  withoutPlugin = undefined;

  check(
    "a request without a Range header is byte-identical with the plugin registered and without it",
    plain.status === controlPlain.status
      && plain.contentEncoding === controlPlain.contentEncoding
      && plain.body.equals(controlPlain.body),
    `with the plugin ${plain.status}/${plain.contentEncoding}/${plain.body.length}B, without it ${controlPlain.status}/${controlPlain.contentEncoding}/${controlPlain.body.length}B`,
  );
  check(
    "the file the build compressed is served compressed on a plain request",
    plain.contentEncoding === "gzip" && plain.body.length < identity.length,
    `content-encoding ${plain.contentEncoding}, ${plain.body.length}B of ${identity.length}B identity`,
  );
  check(
    "a ranged request is answered with 206 and the range headers",
    ranged.status === 206 && ranged.contentRange === `bytes 0-99/${identity.length}` && ranged.acceptRanges === "bytes",
    `status ${ranged.status}, content-range ${ranged.contentRange}, accept-ranges ${ranged.acceptRanges}`,
  );
  check(
    "a ranged request is answered with identity bytes, never a slice of the gzip copy",
    ranged.contentEncoding === null && ranged.body.length === 100 && ranged.body.equals(identity.subarray(0, 100)),
    `content-encoding ${ranged.contentEncoding}, ${ranged.body.length}B, matches the file's first 100 bytes: ${ranged.body.equals(identity.subarray(0, 100))}`,
  );
  check(
    "without the plugin the same ranged request is served whole, which is the behaviour this replaces",
    controlRanged.status === 200 && controlRanged.contentRange === null,
    `status ${controlRanged.status}, content-range ${controlRanged.contentRange}`,
  );
} catch (error) {
  failed += 1;
  console.error(`[range] failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
} finally {
  await withPlugin?.close(true);
  await withoutPlugin?.close(true);
}

if (failed > 0) {
  console.error(`\n${failed} public-asset range check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log("\nAll public-asset range checks passed.");
}
