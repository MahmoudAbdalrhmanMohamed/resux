// Byte-range parsing for public assets. Kept free of any server, filesystem or framework type so the arithmetic can
// be tested on its own: a range response that is off by one byte is a corrupt file, not a slow one.

/** One satisfiable range, inclusive of both ends, as the HTTP header spells them. */
export type SatisfiableByteRange = { start: number; end: number };

/**
 * What a `Range` header means for a file of `size` bytes:
 * - `range`: serve those bytes with 206 and `content-range`;
 * - `unsatisfiable`: the client asked for bytes the file does not have, which is a 416 with `bytes * /size`;
 * - `ignore`: not something this server can honour precisely (malformed, several ranges, an unknown unit), so the
 *   whole file is the answer. Guessing at a partial response is how a media element ends up with a broken file.
 */
export type ByteRangeDecision =
  | { kind: "range"; start: number; end: number }
  | { kind: "unsatisfiable" }
  | { kind: "ignore" };

const BYTE_UNIT = "bytes=";
const DECIMAL = /^\d+$/;

/**
 * Reads a single `Range` header against a file size. Only `bytes` with one range is honoured: multi-range responses
 * need multipart boundaries, and a server that answers only the first of several ranges has sent a different file
 * from the one that was asked for.
 */
export function parseSingleByteRange(value: string | null | undefined, size: number): ByteRangeDecision {
  const header = (value ?? "").trim();
  if (!header) return { kind: "ignore" };
  if (!header.toLowerCase().startsWith(BYTE_UNIT)) return { kind: "ignore" };
  const spec = header.slice(BYTE_UNIT.length).trim();
  if (!spec || spec.includes(",")) return { kind: "ignore" };
  const dash = spec.indexOf("-");
  if (dash === -1) return { kind: "ignore" };
  const first = spec.slice(0, dash).trim();
  const last = spec.slice(dash + 1).trim();
  const total = Number.isFinite(size) && size > 0 ? Math.floor(size) : 0;

  // "-N": the last N bytes, which is what a media element asks for when it wants the tail of a file.
  if (first === "") {
    if (!DECIMAL.test(last)) return { kind: "ignore" };
    const suffix = Number(last);
    if (suffix === 0) return { kind: "unsatisfiable" };
    if (total === 0) return { kind: "unsatisfiable" };
    return { kind: "range", start: Math.max(0, total - suffix), end: total - 1 };
  }

  if (!DECIMAL.test(first)) return { kind: "ignore" };
  const start = Number(first);
  if (last !== "" && !DECIMAL.test(last)) return { kind: "ignore" };
  if (total === 0 || start >= total) return { kind: "unsatisfiable" };
  const requestedEnd = last === "" ? total - 1 : Number(last);
  // An end past the file is not an error: the spec says serve what exists, which is why this clamps rather than refuses.
  const end = Math.min(requestedEnd, total - 1);
  if (end < start) return { kind: "ignore" };
  return { kind: "range", start, end };
}

/** The `Content-Range` value for a satisfiable range, and for the 416 that reports the size instead. */
export function contentRangeHeader(decision: ByteRangeDecision, size: number): string | undefined {
  if (decision.kind === "range") return `bytes ${decision.start}-${decision.end}/${size}`;
  if (decision.kind === "unsatisfiable") return `bytes */${size}`;
  return undefined;
}
