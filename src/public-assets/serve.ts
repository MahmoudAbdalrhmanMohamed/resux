import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { contentRangeHeader, parseSingleByteRange } from "./range.js";

/**
 * Serves a byte range of a public file, and nothing else.
 *
 * Nitro's static middleware sends the whole file and ignores `Range`, so a media element cannot seek in anything a
 * Resux app serves from `public/`. This answers only the requests that ask for a range: everything without the header,
 * and every range that cannot be honoured precisely, returns false and nitro serves it exactly as it did before. That
 * keeps mime handling, caching, route rules and the compressed variants where they were, and confines the new surface
 * to one header.
 *
 * Identity bytes only. The build writes `.br` and `.gz` copies of compressible public files and nitro negotiates them
 * by `Accept-Encoding`; answering a range out of one of those would describe a different representation than the
 * client asked for and hand a media element a slice of a gzip stream.
 */

/** The types a ranged request actually asks for. Anything else is left to nitro. */
const RANGED_CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
};

/** The parts of an h3 event this needs, named so the module does not depend on an h3 version to be useful. */
export type RangedAssetEvent = {
  path?: string;
  /**
   * h3's own handled flag. `event.handled` is a getter with no setter, so assigning to it throws a TypeError after the
   * response has been written - the throw then sends the request into the error handler, which tries to set headers on
   * a response that is already sent and logs ERR_HTTP_HEADERS_SENT. This is the field that getter reads.
   */
  _handled?: boolean;
  node?: {
    req?: { method?: string; url?: string; headers?: Record<string, string | string[] | undefined> };
    res?: {
      writeHead?: (status: number, headers?: Record<string, string>) => void;
      end?: (body?: unknown) => void;
      setHeader?: (name: string, value: string) => void;
    };
  };
};

/** Where public files are at runtime: the build output when it exists, the source folders in dev. */
export function publicAssetRoots(cwd: string): string[] {
  return [
    path.join(cwd, ".output", "public"),
    path.join(cwd, "public"),
    path.join(cwd, ".resux", "public"),
  ];
}

/** The file a request path names under one of the roots, or undefined when it names nothing there. */
function resolveAssetFile(roots: string[], requestPath: string): string | undefined {
  const decoded = decodeURIComponent(requestPath.split("?")[0] ?? "");
  const relative = decoded.replace(/^\/+/, "");
  if (!relative || relative.includes("\0")) return undefined;
  for (const root of roots) {
    const candidate = path.resolve(root, relative);
    // A path that resolves outside the root is not a public file, however it was spelled.
    const within = path.relative(root, candidate);
    if (!within || within.startsWith("..") || path.isAbsolute(within)) continue;
    const stat = statSync(candidate, { throwIfNoEntry: false });
    if (stat?.isFile()) return candidate;
  }
  return undefined;
}

/**
 * What a ranged request asks for, decided once so the node writer and the Response builder cannot disagree.
 */
type RangedAsset =
  | { kind: "none" }
  | { kind: "unsatisfiable"; file: string; size: number; contentType: string }
  | { kind: "range"; file: string; size: number; start: number; end: number; contentType: string; head: boolean };

function decideRangedAsset(event: RangedAssetEvent, options: { roots?: string[] } = {}): RangedAsset {
  const request = event.node?.req;
  if (!request || !event.node?.res?.writeHead) return { kind: "none" };
  const method = (request.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return { kind: "none" };
  const rangeHeader = request.headers?.range;
  if (typeof rangeHeader !== "string" || rangeHeader === "") return { kind: "none" };
  const requestPath = event.path ?? request.url ?? "/";
  const roots = options.roots ?? publicAssetRoots(process.cwd());
  const file = resolveAssetFile(roots, requestPath);
  if (!file) return { kind: "none" };
  const size = statSync(file).size;
  const decision = parseSingleByteRange(rangeHeader, size);
  // Not this server's to answer precisely: nitro sends the whole file, which is the honest answer for a request we
  // cannot honour exactly.
  if (decision.kind === "ignore") return { kind: "none" };
  const contentType = RANGED_CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  if (decision.kind === "unsatisfiable") return { kind: "unsatisfiable", file, size, contentType };
  return { kind: "range", file, size, start: decision.start, end: decision.end, contentType, head: method === "HEAD" };
}

/**
 * Answers a ranged request for a public file by writing to the node response. Returns true when the response was
 * written, false when the request is not this function's to answer and nitro should handle it as it always has.
 *
 * A nitro request hook cannot stop the request: nitro runs its own handlers after the hook whatever the hook did, and
 * the public asset handler then sets headers on a response that is already sent. Prefer `publicAssetRangeResponse`
 * from a layer, which returns the response to h3 and lets the chain end.
 */
export function servePublicAssetRange(event: RangedAssetEvent, options: { roots?: string[] } = {}): boolean {
  const ranged = decideRangedAsset(event, options);
  if (ranged.kind === "none") return false;
  const response = event.node!.res!;
  if (ranged.kind === "unsatisfiable") {
    response.writeHead?.(416, {
      "content-range": `bytes */${ranged.size}`,
      "accept-ranges": "bytes",
      "content-length": "0",
      "content-type": ranged.contentType,
    });
    response.end?.();
    event._handled = true;
    return true;
  }
  const length = ranged.end - ranged.start + 1;
  response.writeHead?.(206, {
    "content-range": `bytes ${ranged.start}-${ranged.end}/${ranged.size}`,
    "accept-ranges": "bytes",
    "content-length": String(length),
    "content-type": ranged.contentType,
  });
  if (ranged.head) {
    response.end?.();
  } else {
    createReadStream(ranged.file, { start: ranged.start, end: ranged.end }).pipe(response as never);
  }
  event._handled = true;
  return true;
}

/**
 * The response for a ranged request, or undefined when the request is not this function's to answer.
 *
 * Returned from an h3 layer rather than written to the node response: a layer's return value ends the request, so
 * nitro's public asset handler never runs, and h3 sends this response itself instead of being handed a response that
 * is already on the wire.
 */
export function publicAssetRangeResponse(
  event: RangedAssetEvent,
  options: { roots?: string[] } = {}
): Response | undefined {
  const ranged = decideRangedAsset(event, options);
  if (ranged.kind === "none") return undefined;
  if (ranged.kind === "unsatisfiable") {
    return new Response(null, {
      status: 416,
      headers: {
        "content-range": `bytes */${ranged.size}`,
        "accept-ranges": "bytes",
        "content-length": "0",
        "content-type": ranged.contentType,
      },
    });
  }
  const length = ranged.end - ranged.start + 1;
  const headers = {
    "content-range": `bytes ${ranged.start}-${ranged.end}/${ranged.size}`,
    "accept-ranges": "bytes",
    "content-length": String(length),
    "content-type": ranged.contentType,
  };
  const body = ranged.head
    ? null
    : (Readable.toWeb(createReadStream(ranged.file, { start: ranged.start, end: ranged.end })) as ReadableStream);
  return new Response(body, { status: 206, headers });
}
