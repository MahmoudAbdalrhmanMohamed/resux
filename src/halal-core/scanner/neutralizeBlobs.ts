// Embedded binary data (base64 images, fonts, source maps) looks like random
// letters, and a keyword rule will sometimes match a few of them by chance (a
// real site tripped the child-safety rule on "CsAm" inside a base64 image). A
// blob is judged by what it is, not by the letters it happens to contain:
//
// - a base64 data: URI with a text type (text/*, JSON, XML, SVG, JavaScript) is
//   decoded and the decoded text is scanned, so a hidden page cannot hide there;
// - a base64 data: URI with any other type (images, fonts, audio, video,
//   octet-stream) is dropped from the scanned text;
// - a long unbroken run of mixed-case base64 characters outside a data: URI is
//   decoded when it is readable text and dropped when it is binary.
//
// Only matching text is affected. Nothing is deleted from the project.

const DATA_HEADER = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[a-z0-9=._+-]+)*;base64,/i;
const TEXT_TYPES = /^(?:text\/|application\/(?:json|xml|javascript|ecmascript|x-javascript|xhtml\+xml|ld\+json)|image\/svg\+xml)/i;
const MIN_RUN = 200;
const MIN_DATA_PAYLOAD = 16;
const MIN_TEXT_DATA_PAYLOAD = 4;
const MAX_HEADER = 160;

// Runs are found with a single linear pass: a regex over a multi-megabyte run
// can overflow the engine stack.
function isBase64Char(code: number, urlSafe: boolean): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
    || code === 43 || code === 47 || (urlSafe && (code === 45 || code === 95));
}

function runEnd(text: string, start: number, urlSafe: boolean): number {
  let i = start;
  while (i < text.length && isBase64Char(text.charCodeAt(i), urlSafe)) i += 1;
  while (i < text.length && text.charCodeAt(i) === 61) i += 1;
  return i;
}

function looksLikeBase64Binary(run: string): boolean {
  return /[A-Z]/.test(run) && /[a-z]/.test(run) && /[0-9]/.test(run);
}

function decodeReadable(base64: string): string | null {
  let decoded: string;
  try {
    decoded = Buffer.from(base64.replaceAll("-", "+").replaceAll("_", "/"), "base64").toString("utf8");
  } catch {
    return null;
  }
  if (decoded.length === 0) return null;
  let printable = 0;
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 0xfffd)) printable += 1;
  }
  return printable / decoded.length >= 0.95 ? decoded : null;
}

/**
 * `onUndecodable` is called for each blob whose decoded bytes are not text, because those bytes are content the scan
 * never read. The caller decides what to do with that; the scanner records it as a review finding naming the file.
 */
export function neutralizeBlobs(
  text: string,
  onUndecodable?: (detail: string) => void,
  onNonTextDataUri?: () => void,
): string {
  // A short document can still hold a short text data URI, so only skip text
  // that is too short for a blob and has no data: URI in it.
  if (text.length < MIN_RUN && !text.toLowerCase().includes("data:")) return text;
  const decodedParts: string[] = [];
  const pieces: string[] = [];
  let cursor = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    const isDataStart = (code === 100 || code === 68) && text.slice(i, i + 5).toLowerCase() === "data:";
    if (isDataStart) {
      const header = DATA_HEADER.exec(text.slice(i, i + MAX_HEADER));
      if (header) {
        const payloadStart = i + header[0].length;
        const end = runEnd(text, payloadStart, true);
        const mime = header[1];
        const isText = mime === undefined || TEXT_TYPES.test(mime);
        if (end - payloadStart >= (isText ? MIN_TEXT_DATA_PAYLOAD : MIN_DATA_PAYLOAD)) {
          if (isText) {
            const decoded = decodeReadable(text.slice(payloadStart, end));
            if (decoded) decodedParts.push(decoded);
            else onUndecodable?.("a text data URI whose decoded bytes are not text");
          } else {
            onNonTextDataUri?.();
          }
          pieces.push(text.slice(cursor, i), "data:[embedded data]");
          cursor = end;
          i = end;
          continue;
        }
      }
    }
    if (isBase64Char(code, false)) {
      const end = runEnd(text, i, false);
      if (end - i >= MIN_RUN) {
        const run = text.slice(i, end);
        if (looksLikeBase64Binary(run)) {
          // A run outside a data: URI is judged by what it is: decoded when it reads as text, dropped when it is
          // binary. A dropped run is bytes the scan never read, so it is recorded as uninspected content like a data
          // URI that declares itself text and then cannot be read as text: content nobody inspected must not be
          // reported as clean, whatever shape it arrived in.
          const decoded = decodeReadable(run);
          if (decoded) decodedParts.push(decoded);
          else onUndecodable?.("a base64 run outside a data: URI whose decoded bytes are not text");
          pieces.push(text.slice(cursor, i), "[embedded data]");
          cursor = end;
        }
      }
      i = end > i ? end : i + 1;
      continue;
    }
    i += 1;
  }
  pieces.push(text.slice(cursor));
  const out = pieces.join("");
  return decodedParts.length > 0 ? `${out}\n${decodedParts.join("\n")}` : out;
}

// Machine-generated runs: a hash, a base64 payload, an inlined binary. Their letters are not words, and a
// normalization pass (leetspeak undo, letter-spacing collapse) can turn four of them into a keyword by chance.
// Blanking keeps the text length so every other offset in the file still points at the same place.
const GENERATED_BASE64_RUN = /[A-Za-z0-9+/_-]{200,}={0,2}/g;
const GENERATED_HEX_RUN = /[0-9a-fA-F]{32,}/g;

export function blankGeneratedRuns(text: string): string {
  if (text.length < 32) {
    return text;
  }
  return text
    .replace(GENERATED_BASE64_RUN, (run) => " ".repeat(run.length))
    .replace(GENERATED_HEX_RUN, (run) => " ".repeat(run.length));
}
