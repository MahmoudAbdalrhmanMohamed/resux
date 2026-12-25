// The shapes the build generates, and the two functions that blank them. They live here rather than in the built-output
// scanner because the runtime verifier needs them: the scanner imports typescript at module scope, and a request that
// scans a response must not pay for the compiler - on 1.16.2 that import put the scanner on the boot path of every
// deployed function, the artifact did not carry typescript, and every route answered 500 with ERR_MODULE_NOT_FOUND.
// Nothing in this file imports anything: it is text in, text out.

// Nitro writes every bundled asset into the server file with a content-hash ETag: the file size in hex, a dash
// and the 27-character base64 SHA-1 of the file (`"etag":"\"790-njNj...\"","mtime":"..."`). The hash is a machine
// value, not text anyone wrote, and it changes whenever the asset changes. Any four letters appear in some hash
// now and then (about 2 in 100,000 per ETag for a four-letter term, case ignored), so a clean build could fail on
// one. Only this exact shape is blanked: hex size, dash, 27 base64 characters, then the mtime field Nitro writes
// right after it. Text that does not have that whole shape is scanned as before.
const ASSET_ETAG = /"etag":[ \t]*"\\"[0-9a-f]{1,12}-[A-Za-z0-9+/]{27}\\"",\s*"mtime":/g;

export function withoutAssetEtags(text: string): string {
  return text.includes('"etag"') ? text.replace(ASSET_ETAG, '"etag":"[etag]","mtime":') : text;
}

// The bundler names each chunk after a content hash and Nitro writes compressed copies beside it: `m68.CSAM-KMr.mjs`,
// `m68.CSAM-KMr.mjs.br`, `m68.CSAM-KMr.mjs.gz`. The hash is a machine value: nobody typed it, it changes whenever the
// chunk changes, and any four letters turn up in one now and then. This is the same case as the asset ETag above, so
// the same reasoning applies. Only the hash segment of a generated name is blanked, in place and at the same length so
// every reported offset stays where it was. A name the project chose, and every other byte of the file, is scanned as
// before.
const GENERATED_CHUNK_NAME = /\b(m\d+\.)([A-Za-z0-9_-]{8})(\.(?:mjs|cjs|js))((?:\.(?:br|gz))?)\b/g;

// Client chunks and stylesheets the bundler named after their hash: `entry.Bx7kLp2q.js`, `main.C3f9Qa1z.css`. The
// hash segment has to carry a digit, which keeps a hand-written name such as `app.sections.js` out of it. Only script
// and style names take this shape, so a data file the project ships keeps its own name.
const GENERATED_ASSET_NAME = /\b([A-Za-z0-9_$-]{1,64}\.)(?=[A-Za-z0-9_-]*\d)([A-Za-z0-9_-]{8})(\.(?:mjs|cjs|js|css))((?:\.(?:br|gz))?)\b/g;

// The server bundle carries the build id Nitro generated for this build: `"buildId":"a1b2c3d4"`.
const BUILD_ID = /("buildId"[ \t]*:[ \t]*")([A-Za-z0-9_-]{4,})(")/g;

const blankHash = (hash: string) => "x".repeat(hash.length);

/**
 * A generated hash segment carries mixed case, because it is base64 of a content digest. A name someone typed - a word,
 * or a word with digits after it - does not, and blanking it would take a real name out of the scan: `m68.casino99.mjs`
 * is a name, not a hash, and the word inside it has to be read. A lowercase-only segment is therefore scanned, which is
 * the fail-closed side of the same rule.
 */
const looksGenerated = (segment: string) => /[A-Z]/.test(segment) && /[a-z]/.test(segment);

/** Blanks the generated part of names the bundler made, so a hash cannot fail a clean build on letters nobody wrote. */
export function withoutGeneratedNames(text: string): string {
  let out = text;
  if (out.includes(".js") || out.includes(".mjs") || out.includes(".css")) {
    out = out
      .replace(GENERATED_CHUNK_NAME, (_match, pre: string, hash: string, ext: string, enc: string) => pre + (looksGenerated(hash) ? blankHash(hash) : hash) + ext + enc)
      .replace(GENERATED_ASSET_NAME, (_match, pre: string, hash: string, ext: string, enc: string) => pre + (looksGenerated(hash) ? blankHash(hash) : hash) + ext + enc);
  }
  if (out.includes('"buildId"')) {
    out = out.replace(BUILD_ID, (_match, pre: string, id: string, post: string) => pre + blankHash(id) + post);
  }
  return out;
}

// A build writes absolute paths into what it produces: a source map's `sources`, a manifest's app root, an error message
// quoting a file. Those paths are machine values - the project's own directory name, and in CI whatever a temporary
// directory was called - and a four-letter term inside one is not a word anybody wrote. A clean build has already
// failed on exactly that: `/tmp/resux-browser-CsAmUf/browser-app` matched the child-safety rule in 20 server chunks,
// because the rule is a bare substring and the directory had been named at random. The rule stays a bare substring -
// narrowing it would stop matching `csamporn` and still match a mixed-case random suffix, which is what the failure
// was - and the machine value is excluded instead, the same way the hashes above are.
//
// Only the root path itself is blanked, in every separator spelling and the escaped form a JavaScript string carries,
// in place and at the same length so every reported offset stays where it was, and only where the match ends at a path
// boundary - so `/app` does not eat `/application`. A project that names its folder after a flagged word is still read
// wherever the project writes its own name: package.json, a page's text, a route. What is not read is a path the build
// printed.
// Where a path can end in text: a separator, a quote of either kind or the backtick of a template literal, whitespace,
// the punctuation a sentence or a call puts after it, or the end of the string.
const PATH_END = "(?=[\\\\/\"'`\\s);,\\]}]|$)";

export function withoutBuildRootPath(text: string, ...roots: Array<string | undefined>): string {
  let out = text;
  for (const root of roots) {
    if (!root || root.length < 3) {
      continue;
    }
    // A cheap test first: most files never mention the root, and a regex per file per root is the whole cost of this.
    const tail = root.split(/[\\/]/).filter(Boolean).pop();
    if (!tail || !out.includes(tail)) {
      continue;
    }
    for (const variant of rootSpellings(root)) {
      if (!out.includes(variant)) {
        continue;
      }
      const pattern = new RegExp(`${escapeForRegExp(variant)}${PATH_END}`, "g");
      out = out.replace(pattern, "x".repeat(variant.length));
    }
  }
  return out;
}

/** Every spelling the same root can take in text a build wrote: POSIX, Windows, and Windows as a JS string escapes it. */
function rootSpellings(root: string): string[] {
  const forward = root.replace(/\\/g, "/");
  const backward = root.replace(/\//g, "\\");
  return [...new Set([root, forward, backward, backward.replace(/\\/g, "\\\\")])];
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A masked window around one hit in the text it was found in: the characters either side, with the matched letters
 * replaced by asterisks. The built-output pass prints this, so a refusal names the file, the offset and the shape of
 * what tripped it without printing the letters; the runtime response scan printed only the pattern, which is why one CI
 * failure needed a probe round to learn that the match was the inside of a generated name.
 */
export function maskedHitWindow(text: string, offset: number, length: number, context = 40): string {
  const start = Math.max(0, offset - context);
  const end = Math.min(text.length, offset + length + context);
  const before = printableWindow(text.slice(start, offset));
  const after = printableWindow(text.slice(offset + length, end));
  return `${start > 0 ? "\u2026" : ""}${before}${"*".repeat(length)}${after}${end < text.length ? "\u2026" : ""}`;
}

/** Control characters would break the log line, so a window prints them as spaces. */
function printableWindow(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ");
}
