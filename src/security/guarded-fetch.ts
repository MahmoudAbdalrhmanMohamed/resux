import { lookup } from "node:dns/promises";
import {
  ResuxGuardedUrlError,
  assertSafeResuxUrlShape,
  guardedMessages,
  isLoopbackHost,
  isPrivateNetworkAddress,
  loopbackPortOf,
  type ResuxGuardedFetchMessages,
  type ResuxGuardedFetchPolicy,
  type ResuxUrlShapeVerdict,
} from "./guarded-url.js";

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

export { guardedMessages, isPrivateNetworkAddress, isLoopbackHost, loopbackPortOf };
export type { ResuxGuardedFetchMessages, ResuxGuardedFetchPolicy };

export const RESUX_MEDIA_FETCH_TIMEOUT_MS = 30_000;
export const RESUX_IMAGE_MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const RESUX_VIDEO_MAX_SOURCE_BYTES = 256 * 1024 * 1024;
const RESUX_MEDIA_MAX_REDIRECTS = 5;

export type ResuxMediaFetchErrorCode =
  | "unsafe_url"
  | "timeout"
  | "too_large"
  | "too_many_redirects"
  | "network";

export class ResuxMediaFetchError extends Error {
  readonly code: ResuxMediaFetchErrorCode;
  readonly statusCode: number;

  constructor(code: ResuxMediaFetchErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "ResuxMediaFetchError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface ResuxGuardedFetchResult {
  response: Response;
  body: Buffer | null;
  /** The URL whose bytes these are, after any redirects - what a record of provenance has to name. */
  finalUrl: URL;
  /** Every URL the fetch went through, in order. */
  hops: URL[];
}

export interface ResuxFetchedMediaSource {
  response: Response;
  body: Buffer | null;
  finalUrl: URL;
}

export interface ResuxMediaFetchDependencies {
  fetch?: typeof globalThis.fetch;
  resolveAddresses?: (hostname: string) => Promise<string[]>;
  isCloudflareRuntime?: () => boolean;
  fetchPinnedNode?: (
    target: URL,
    address: string,
    accept: string | undefined,
    signal: AbortSignal,
    headers?: Record<string, string>,
    method?: string,
    body?: string | Uint8Array,
  ) => Promise<Response>;
}

function mediaError(
  code: ResuxMediaFetchErrorCode,
  message: string,
  statusCode: number,
): ResuxMediaFetchError {
  return new ResuxMediaFetchError(code, message, statusCode);
}

function mediaTimeoutError(timeoutMs: number): ResuxMediaFetchError {
  return mediaError(
    "timeout",
    `Media source request timed out after ${timeoutMs}ms.`,
    504,
  );
}

async function resolveHostnameAddresses(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

/**
 * Refuses a URL this fetch may not reach, and returns the addresses it resolved to so the caller can pin them. The
 * scheme is checked on every hop, so a redirect out of the allowed scheme is refused like any other hop would be.
 */
/**
 * The configured origin as a trusted origin, when it is loopback and its port is the one that was granted. Anything
 * else answers undefined, so no other origin is ever trusted by this route.
 */
export function loopbackOriginFor(configuredOrigin: string | undefined, grantedPort: number | undefined): string | undefined {
  if (!configuredOrigin || typeof grantedPort !== "number") {
    return undefined;
  }
  try {
    const parsed = new URL(configuredOrigin);
    return loopbackPortOf(parsed) === grantedPort ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

export async function assertSafeResuxUrl(
  target: URL,
  policy: ResuxGuardedFetchPolicy,
  resolveAddresses: (hostname: string) => Promise<string[]> = resolveHostnameAddresses,
  trustedLoopbackPort?: number,
): Promise<string[]> {
  const messages = guardedMessages(policy);
  // Every check that needs no network, shared with the browser-side transport. Its errors are translated into this
  // module's own so a caller that has always caught a media fetch error keeps catching one.
  let verdict: ResuxUrlShapeVerdict;
  try {
    verdict = assertSafeResuxUrlShape(target, policy, trustedLoopbackPort);
  } catch (error) {
    if (error instanceof ResuxGuardedUrlError) {
      const code: ResuxMediaFetchErrorCode = error.code === "protocol" || error.code === "credentials"
        ? "unsafe_url"
        : error.code;
      throw mediaError(code, error.message, error.statusCode);
    }
    throw error;
  }
  // Only a hop the caller's own configuration trusted skips resolution. Every other host is resolved and refused when
  // it answers with a private address. A loopback name that was not granted never reaches this point: the shape check
  // refuses it by name, so a hosts entry cannot decide whether the refusal applies.
  if (verdict.kind === "granted") {
    return [];
  }
  if (verdict.kind === "literal") {
    return [verdict.address];
  }

  const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  let addresses: string[];
  try {
    addresses = await resolveAddresses(hostname);
  } catch {
    throw mediaError("network", messages.unresolvable, 502);
  }
  const uniqueAddresses = [...new Set(addresses)];
  if (uniqueAddresses.length === 0 || uniqueAddresses.some(isPrivateNetworkAddress)) {
    throw mediaError("unsafe_url", messages.privateTarget, 400);
  }
  return uniqueAddresses;
}

/**
 * Fetches a URL under a policy, one hop at a time: every hop is validated before it is fetched, the address that was
 * validated is the address that is fetched, a redirect is re-validated rather than followed blindly, the body is capped
 * and the whole thing is bounded by a timeout. What comes back says which URL its bytes are actually from.
 */
export async function fetchResuxGuardedUrl(
  sourceUrl: URL,
  policy: ResuxGuardedFetchPolicy,
  dependencies: ResuxMediaFetchDependencies = {},
): Promise<ResuxGuardedFetchResult> {
  const messages = guardedMessages(policy);
  const maxRedirects = policy.maxRedirects ?? RESUX_MEDIA_MAX_REDIRECTS;
  const controller = new AbortController();
  const timeoutMs = policy.timeoutMs;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const hops: URL[] = [];
  let currentUrl = new URL(sourceUrl);

  try {
    for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
      const addresses = await raceAgainstAbort(
        assertSafeResuxUrl(
          currentUrl,
          policy,
          dependencies.resolveAddresses ?? resolveHostnameAddresses,
          redirects === 0 ? policy.trustedLoopbackPort : undefined,
        ),
        controller.signal,
        timeoutMs,
      );
      hops.push(new URL(currentUrl));

      let response: Response;
      try {
        response = await fetchValidatedMediaUrl(
          currentUrl,
          addresses,
          policy.accept,
          controller.signal,
          dependencies,
          headersForHop(currentUrl, policy),
          policy.method,
          policy.body,
        );
      } catch (error) {
        if (controller.signal.aborted) throw mediaTimeoutError(timeoutMs);
        if (error instanceof ResuxMediaFetchError) throw error;
        throw mediaError("network", messages.network(error instanceof Error ? error.message : ""), 502);
      }

      if (isRedirectStatus(response.status)) {
        const location = response.headers.get("location");
        if (!location) {
          await cancelResponseBody(response);
          return { response, body: null, finalUrl: currentUrl, hops };
        }
        await cancelResponseBody(response);
        if (redirects >= maxRedirects) {
          throw mediaError("too_many_redirects", messages.tooManyRedirects, 502);
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }

      if (!response.ok) {
        await cancelResponseBody(response);
        return { response, body: null, finalUrl: currentUrl, hops };
      }

      const body = await readBodyWithLimit(response, policy.maxBytes, messages);
      return { response, body, finalUrl: currentUrl, hops };
    }
  } catch (error) {
    if (controller.signal.aborted && !(error instanceof ResuxMediaFetchError)) {
      throw mediaTimeoutError(timeoutMs);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  throw mediaError("too_many_redirects", messages.tooManyRedirects, 502);
}

/** The policy the media endpoints fetch under, with the messages they have always used. */
export function resuxMediaFetchPolicy(options: {
  maxBytes: number;
  timeoutMs: number;
  accept?: string;
  trustedLoopbackPort?: number;
  /** The app's own origin, so a redirect back to it is trusted on that hop too when it is the granted loopback. */
  requestOrigin?: string;
  /**
   * The incoming request's cookie header. It travels only to the app's own origin, which is the origin the browser sent
   * it to: a deployment behind authentication (Vercel's preview protection, a staging basic-auth) answers an
   * unauthenticated fetch of its own static files with a login page, so an image source on that origin was HTML and the
   * endpoint answered 501 for a visitor who could see the page perfectly well.
   */
  cookie?: string;
  /**
   * A deployment-protection bypass secret, sent as `x-vercel-protection-bypass` to the app's own origin only. Vercel
   * issues one for a project with "Protection Bypass for Automation" on, in `VERCEL_AUTOMATION_BYPASS_SECRET`, and a
   * build or a check with no session has no other way to read its own deployment.
   */
  bypassSecret?: string;
}): ResuxGuardedFetchPolicy {
  const sameOrigin = originOf(options.requestOrigin);
  const sameOriginHeaders = mediaSameOriginHeaders(options.cookie, options.bypassSecret);
  return {
    protocols: ["http:", "https:"],
    maxBytes: options.maxBytes,
    timeoutMs: options.timeoutMs,
    accept: options.accept,
    trustedLoopbackPort: options.trustedLoopbackPort,
    trustedLoopbackOrigin: loopbackOriginFor(options.requestOrigin, options.trustedLoopbackPort),
    ...(sameOrigin && sameOriginHeaders ? { sameOrigin, sameOriginHeaders } : {}),
    noun: "Media source",
    messages: {
      protocol: () => "Media sources must use HTTP or HTTPS.",
      credentials: "Media source URLs cannot contain credentials.",
      privateTarget: "Media source resolves to a local or private network target.",
      unresolvable: "Media source hostname could not be resolved.",
      timeout: (timeoutMs) => `Media source request timed out after ${timeoutMs}ms.`,
      tooLarge: (maxBytes) => `Media source exceeds the ${maxBytes}-byte safety limit.`,
      tooManyRedirects: "Media source exceeded the redirect safety limit.",
      network: (detail) => (detail ? `Failed to fetch media source: ${detail}` : "Failed to fetch media source."),
    },
  };
}

export async function assertSafeResuxMediaUrl(
  target: URL,
  _requestOrigin: string,
  resolveAddresses: (hostname: string) => Promise<string[]> = resolveHostnameAddresses,
  trustedLoopbackPort?: number,
): Promise<string[]> {
  return assertSafeResuxUrl(
    target,
    resuxMediaFetchPolicy({
      maxBytes: RESUX_IMAGE_MAX_SOURCE_BYTES,
      timeoutMs: RESUX_MEDIA_FETCH_TIMEOUT_MS,
      trustedLoopbackPort,
      requestOrigin: _requestOrigin,
    }),
    resolveAddresses,
    trustedLoopbackPort,
  );
}

/**
 * The headers one hop is fetched with: the policy's own, plus the same-origin credentials when this hop is that origin.
 * The check is on the hop, not the request, because a same-origin source may redirect anywhere - and a redirect to
 * another site must not carry the visitor's cookies or a deployment's bypass secret with it.
 */
function headersForHop(target: URL, policy: ResuxGuardedFetchPolicy): Record<string, string> | undefined {
  if (!policy.sameOrigin || !policy.sameOriginHeaders) {
    return policy.headers;
  }
  if (target.origin !== policy.sameOrigin) {
    return policy.headers;
  }
  return { ...(policy.headers ?? {}), ...policy.sameOriginHeaders };
}

/**
 * The credentials a media fetch may carry to the app's own origin, and nothing when it has none. Both are the app's own:
 * the cookie header the browser addressed to this origin, and the bypass secret the platform gave this deployment.
 */
function mediaSameOriginHeaders(
  cookie: string | undefined,
  bypassSecret: string | undefined,
): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  const cookieValue = cookie?.trim();
  if (cookieValue) headers.cookie = cookieValue;
  const secret = bypassSecret?.trim();
  if (secret) headers["x-vercel-protection-bypass"] = secret;
  return Object.keys(headers).length > 0 ? headers : undefined;
}

/** The origin of a request origin string, or undefined when it is not one. */
function originOf(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function isCloudflareWorkersRuntime(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

function toResponseHeaders(rawHeaders: string[]): Headers {
  const headers = new Headers();
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index];
    const value = rawHeaders[index + 1];
    if (name && value !== undefined) headers.append(name, value);
  }
  return headers;
}

function fetchPinnedNodeMediaUrl(
  target: URL,
  address: string,
  accept: string | undefined,
  signal: AbortSignal,
  headers?: Record<string, string>,
  method = "GET",
  body?: string | Uint8Array,
): Promise<Response> {
  const request = target.protocol === "https:" ? httpsRequest : httpRequest;
  const requestHeaders: Record<string, string> = {
    host: target.host,
    "accept-encoding": "identity",
    ...(headers ?? {}),
  };
  if (accept) requestHeaders.accept = accept;

  return new Promise((resolve, reject) => {
    const req = request({
      protocol: target.protocol,
      hostname: address,
      port: target.port || undefined,
      method,
      path: `${target.pathname}${target.search}`,
      headers: requestHeaders,
      signal,
      ...(target.protocol === "https:" ? { servername: target.hostname } : {}),
    }, (incoming) => {
      const status = incoming.statusCode ?? 502;
      const init: ResponseInit = {
        status,
        statusText: incoming.statusMessage,
        headers: toResponseHeaders(incoming.rawHeaders),
      };
      if (status === 204 || status === 205 || status === 304) {
        incoming.resume();
        resolve(new Response(null, init));
        return;
      }
      const body = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      resolve(new Response(body, init));
    });
    req.once("error", reject);
    req.end(body);
  });
}

async function raceAgainstAbort<T>(
  operation: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  if (signal.aborted) throw mediaTimeoutError(timeoutMs);

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(mediaTimeoutError(timeoutMs));
    signal.addEventListener("abort", onAbort, { once: true });
    void operation.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

async function fetchValidatedMediaUrl(
  target: URL,
  addresses: string[],
  accept: string | undefined,
  signal: AbortSignal,
  dependencies: ResuxMediaFetchDependencies,
  headers?: Record<string, string>,
  method = "GET",
  body?: string | Uint8Array,
): Promise<Response> {
  const init: RequestInit = {
    method,
    body: body as BodyInit | undefined,
    headers: { ...(headers ?? {}), ...(accept ? { accept } : {}) },
    redirect: "manual",
    signal,
  };
  if (dependencies.fetch) return dependencies.fetch(target, init);

  const cloudflare = dependencies.isCloudflareRuntime?.() ?? isCloudflareWorkersRuntime();
  if (!cloudflare && addresses.length > 0) {
    const pinnedFetch = dependencies.fetchPinnedNode ?? fetchPinnedNodeMediaUrl;
    let lastError: unknown;
    for (const address of addresses) {
      try {
        return await pinnedFetch(target, address, accept, signal, headers, method, body);
      } catch (error) {
        if (signal.aborted) throw error;
        lastError = error;
      }
    }
    throw lastError ?? mediaError("network", "Failed to fetch media source.", 502);
  }

  if (typeof globalThis.fetch !== "function") {
    throw mediaError("network", "Fetch is unavailable in this runtime.", 502);
  }
  return globalThis.fetch(target, init);
}

function sourceTooLargeError(messages: ResuxGuardedFetchMessages, maxBytes: number): ResuxMediaFetchError {
  return mediaError("too_large", messages.tooLarge(maxBytes), 413);
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
  messages: ResuxGuardedFetchMessages,
): Promise<Buffer> {
  const rawLength = response.headers.get("content-length");
  if (rawLength) {
    const contentLength = Number(rawLength);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw sourceTooLargeError(messages, maxBytes);
    }
  }

  if (!response.body) {
    const body = Buffer.from(await response.arrayBuffer());
    if (body.byteLength > maxBytes) throw sourceTooLargeError(messages, maxBytes);
    return body;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw sourceTooLargeError(messages, maxBytes);
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

async function cancelResponseBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

export async function fetchResuxMediaSource(
  sourceUrl: URL,
  options: {
    requestOrigin: string;
    accept?: string;
    maxBytes: number;
    timeoutMs?: number;
    trustedLoopbackPort?: number;
    /** The incoming request's cookie header, carried only to the app's own origin. */
    cookie?: string;
    /** A deployment-protection bypass secret, carried only to the app's own origin. */
    bypassSecret?: string;
  },
  dependencies: ResuxMediaFetchDependencies = {},
): Promise<ResuxFetchedMediaSource> {
  const result = await fetchResuxGuardedUrl(
    sourceUrl,
    resuxMediaFetchPolicy({
      maxBytes: options.maxBytes,
      timeoutMs: options.timeoutMs ?? RESUX_MEDIA_FETCH_TIMEOUT_MS,
      accept: options.accept,
      trustedLoopbackPort: options.trustedLoopbackPort,
      requestOrigin: options.requestOrigin,
      cookie: options.cookie,
      bypassSecret: options.bypassSecret,
    }),
    dependencies,
  );
  return { response: result.response, body: result.body, finalUrl: result.finalUrl };
}
