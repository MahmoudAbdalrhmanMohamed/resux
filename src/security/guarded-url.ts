/**
 * The rules a guarded fetch applies to a URL, in a form that runs anywhere.
 *
 * The transport differs by runtime - the server pins the address it validated over a node socket, a browser cannot - but
 * the rules do not: which schemes a hop may use, that credentials are refused, that a private address is refused unless
 * the caller configured that address itself, that every hop is validated before it is fetched, and that the body is
 * capped. This module holds those rules and no node builtin, so the icon fetcher can share them in the browser graph.
 */

export interface ResuxGuardedFetchMessages {
  protocol(protocols: string, received: string): string;
  credentials: string;
  privateTarget: string;
  unresolvable: string;
  timeout(timeoutMs: number): string;
  tooLarge(maxBytes: number): string;
  tooManyRedirects: string;
  network(detail: string): string;
}

export interface ResuxGuardedFetchPolicy {
  /** Schemes every hop must use. A redirect to anything else is refused, not followed. */
  protocols: readonly string[];
  maxBytes: number;
  timeoutMs: number;
  maxRedirects?: number;
  accept?: string;
  headers?: Record<string, string>;
  /**
   * The origin the caller's request arrived on. `sameOriginHeaders` travel only to a hop on this origin: they carry
   * credentials the app holds for itself - the visitor's cookie header, a deployment-protection bypass secret - and a
   * hop anywhere else is a different site, which must never see them.
   */
  sameOrigin?: string;
  sameOriginHeaders?: Record<string, string>;
  /** Defaults to GET. A body is sent only when one is given. */
  method?: string;
  body?: string | Uint8Array;
  /**
   * Granted to a loopback host on that port, on the first hop only. A redirect is not covered by this: a hop the project
   * configured is trusted on any redirect through `trustedLoopbackOrigin` below, and a redirect to any other loopback
   * port is refused.
   */
  trustedLoopbackPort?: number;
  /**
   * The origin the project configured, when that origin is loopback. A hop on this origin is trusted on any redirect:
   * the project named this origin, so a local endpoint that answers 307 for a missing trailing slash, or a local
   * http-to-https proxy, still works - while a redirect to any other origin, including a different loopback port, is
   * refused.
   */
  trustedLoopbackOrigin?: string;
  /** What to call the thing in a message, e.g. "Media source" or "Font". */
  noun: string;
  /** Message overrides, so a caller that shipped these strings keeps them. */
  messages?: Partial<ResuxGuardedFetchMessages>;
}

export class ResuxGuardedUrlError extends Error {
  readonly code: "unsafe_url" | "protocol" | "credentials" | "too_large" | "too_many_redirects" | "timeout" | "network";
  readonly statusCode: number;

  constructor(code: ResuxGuardedUrlError["code"], message: string, statusCode: number) {
    super(message);
    this.name = "ResuxGuardedUrlError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function guardedMessages(policy: ResuxGuardedFetchPolicy): ResuxGuardedFetchMessages {
  const noun = policy.noun;
  const fallback: ResuxGuardedFetchMessages = {
    protocol: (protocols, received) => `${noun} must use ${protocols}, but the URL uses ${received}.`,
    credentials: `${noun} URLs cannot contain credentials.`,
    privateTarget: `${noun} resolves to a local or private network target.`,
    unresolvable: `${noun} hostname could not be resolved.`,
    timeout: (timeoutMs) => `${noun} request timed out after ${timeoutMs}ms.`,
    tooLarge: (maxBytes) => `${noun} exceeds the ${maxBytes}-byte safety limit.`,
    tooManyRedirects: `${noun} exceeded the redirect safety limit.`,
    network: (detail) => `Failed to fetch ${noun.toLowerCase()}: ${detail}`,
  };
  return { ...fallback, ...(policy.messages ?? {}) };
}

function ipFamily(address: string): 0 | 4 | 6 {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return 4;
  if (address.includes(":")) return 6;
  return 0;
}

export function isPrivateNetworkAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%", 1)[0] ?? "";
  const family = ipFamily(normalized);
  if (family === 4) return isPrivateIpv4(normalized);
  if (family === 6) return isPrivateIpv6(normalized);
  return true;
}

function isPrivateIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) {
    return true;
  }
  const [a, b, c] = octets as [number, number, number, number];
  return a === 0
    || a === 10
    || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)
    || (a === 192 && b === 0 && c === 2)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224;
}

function isPrivateIpv6(address: string): boolean {
  const segments = expandIpv6(address);
  if (!segments) return true;

  const allZero = segments.every((segment) => segment === 0);
  const loopback = segments.slice(0, 7).every((segment) => segment === 0) && segments[7] === 1;
  if (allZero || loopback) return true;

  const first = segments[0] ?? 0;
  if ((first & 0xfe00) === 0xfc00
    || (first & 0xffc0) === 0xfe80
    || (first & 0xffc0) === 0xfec0
    || (first & 0xff00) === 0xff00
    || (first === 0x2001 && segments[1] === 0x0db8)) {
    return true;
  }

  if (first === 0x2002) {
    const high = segments[1] ?? 0;
    const low = segments[2] ?? 0;
    const ipv4 = `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
    return isPrivateIpv4(ipv4);
  }

  const ipv4Mapped = segments.slice(0, 5).every((segment) => segment === 0)
    && segments[5] === 0xffff;
  const ipv4Compatible = segments.slice(0, 6).every((segment) => segment === 0);
  const nat64 = first === 0x64
    && segments[1] === 0xff9b
    && segments.slice(2, 6).every((segment) => segment === 0);
  if (!ipv4Mapped && !ipv4Compatible && !nat64) return false;

  const ipv4 = `${(segments[6] ?? 0) >> 8}.${(segments[6] ?? 0) & 0xff}.${(segments[7] ?? 0) >> 8}.${(segments[7] ?? 0) & 0xff}`;
  return isPrivateIpv4(ipv4);
}

function expandIpv6(address: string): number[] | null {
  let input = address;
  let ipv4Tail: number[] = [];
  const lastColon = input.lastIndexOf(":");
  const possibleIpv4 = lastColon >= 0 ? input.slice(lastColon + 1) : input;
  if (possibleIpv4.includes(".")) {
    if (ipFamily(possibleIpv4) !== 4) return null;
    const octets = possibleIpv4.split(".").map(Number);
    ipv4Tail = [
      ((octets[0] ?? 0) << 8) | (octets[1] ?? 0),
      ((octets[2] ?? 0) << 8) | (octets[3] ?? 0),
    ];
    input = input.slice(0, lastColon) + ":ipv4";
  }

  const halves = input.split("::");
  if (halves.length > 2) return null;

  const parseHalf = (value: string): number[] | null => {
    if (!value) return [];
    const parsed: number[] = [];
    for (const part of value.split(":")) {
      if (part === "ipv4") {
        parsed.push(...ipv4Tail);
      } else if (/^[0-9a-f]{1,4}$/i.test(part)) {
        parsed.push(Number.parseInt(part, 16));
      } else {
        return null;
      }
    }
    return parsed;
  };

  const left = parseHalf(halves[0] ?? "");
  const right = parseHalf(halves[1] ?? "");
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;

  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost"
    || hostname.endsWith(".localhost")
    || hostname === "127.0.0.1"
    || hostname === "::1";
}

/** The port of a configured origin that is itself loopback, or undefined for any other origin. */
export function loopbackPortOf(target: URL): number | undefined {
  const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!isLoopbackHost(hostname)) {
    return undefined;
  }
  if (target.port) {
    return Number(target.port);
  }
  return target.protocol === "https:" ? 443 : 80;
}

/**
 * What the shape checks decided about one hop.
 *
 * `granted` is the loopback carve-out and nothing else, so a caller never has to infer it from a null: a name that
 * still has to be resolved and a hop the caller's own configuration trusted are different answers, and treating them
 * the same is what let a `localhost` URL skip the private-address refusal entirely.
 */
export type ResuxUrlShapeVerdict =
  | { kind: "literal"; address: string }
  | { kind: "resolve" }
  | { kind: "granted" };

/** Whether a URL is the origin it was configured as, compared the way a browser compares origins. */
function sameOrigin(target: URL, configuredOrigin: string): boolean {
  try {
    return new URL(configuredOrigin).origin === target.origin;
  } catch {
    return false;
  }
}

/**
 * The checks that need no network: the scheme of this hop, credentials, and a hostname that is a private address or a
 * private name. Answers with the literal address to fetch, with `resolve` when the caller has to resolve the name, or
 * with `granted` when this hop was granted the loopback carve-out.
 */
export function assertSafeResuxUrlShape(
  target: URL,
  policy: ResuxGuardedFetchPolicy,
  trustedLoopbackPort?: number,
  trustedOrigin: string = policy.trustedLoopbackOrigin ?? "",
): ResuxUrlShapeVerdict {
  const messages = guardedMessages(policy);
  const allowed = policy.protocols.join(" or ");
  if (!policy.protocols.includes(target.protocol)) {
    throw new ResuxGuardedUrlError("protocol", messages.protocol(allowed, target.protocol), 400);
  }
  if (target.username || target.password) {
    throw new ResuxGuardedUrlError("credentials", messages.credentials, 400);
  }

  const hostname = target.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const targetPort = target.port ? Number(target.port) : target.protocol === "https:" ? 443 : 80;
  // The configured origin, on any hop. A redirect to the same origin the project named is the same server it already
  // trusted; a redirect anywhere else is judged like any other hop, including a different loopback port.
  if (trustedOrigin && isLoopbackHost(hostname) && sameOrigin(target, trustedOrigin)) {
    return { kind: "granted" };
  }
  if (
    typeof trustedLoopbackPort === "number"
    && Number.isInteger(trustedLoopbackPort)
    && trustedLoopbackPort > 0
    && trustedLoopbackPort <= 65_535
    && targetPort === trustedLoopbackPort
    && isLoopbackHost(hostname)
  ) {
    return { kind: "granted" };
  }
  if (!hostname || hostname.endsWith(".local")) {
    throw new ResuxGuardedUrlError("unsafe_url", messages.privateTarget, 400);
  }
  // A loopback name that was not granted the carve-out is refused by name, before anything resolves it: `localhost`
  // and every name under `.localhost` are loopback by definition, so resolving one first would let a hosts entry
  // decide whether the refusal applies. This is what the media path did before the guard was generalised.
  if (isLoopbackHost(hostname)) {
    throw new ResuxGuardedUrlError("unsafe_url", messages.privateTarget, 400);
  }
  if (ipFamily(hostname) !== 0) {
    if (isPrivateNetworkAddress(hostname)) {
      throw new ResuxGuardedUrlError("unsafe_url", messages.privateTarget, 400);
    }
    return { kind: "literal", address: hostname };
  }
  return { kind: "resolve" };
}

/**
 * The transport for the fetch a caller makes without a Node socket: the icon fetcher's, in the browser and on the
 * server alike.
 *
 * The redirect mode is chosen by the runtime this call is actually running in, because the two can do different things
 * and each should behave like what it can do. In a browser there is a `window`: the browser follows the redirect itself
 * and a page cannot inspect the hops, so `redirect: "follow"` is the only setting that lets a provider behind a proxy or
 * a CDN work at all, and a browser will not let a page read a private address the page was not served from. That is a
 * limit of that runtime, stated rather than hidden. With no `window` - a build, SSR, a script - nothing forces the
 * redirect to be followed blindly, so it is handled by hand here and every hop is validated before it is fetched, the
 * same rule the server transport applies. A build-time icon fetch must not be able to walk into a private address
 * through a provider's redirect just because it shares a function with a browser.
 */
/**
 * `follow` only in a browser, where the browser owns the redirect and a page cannot see the hops. Everywhere else the
 * transport reads the redirect itself and validates the next hop, which is the same rule the server transport applies.
 */
export function redirectMode(): RequestRedirect {
  return typeof (globalThis as { window?: unknown }).window === "undefined" ? "manual" : "follow";
}

export async function fetchResuxGuardedUrlWithFetch(
  sourceUrl: URL,
  policy: ResuxGuardedFetchPolicy,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ response: Response; body: Buffer | Uint8Array | null; finalUrl: URL }> {
  const messages = guardedMessages(policy);
  const maxRedirects = policy.maxRedirects ?? 5;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), policy.timeoutMs);
  let currentUrl = new URL(sourceUrl);

  try {
    for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
      assertSafeResuxUrlShape(currentUrl, policy, redirects === 0 ? policy.trustedLoopbackPort : undefined);
      // The href, not the URL object: a caller that stubs fetch sees the same string it always did.
      const response = await fetchImpl(currentUrl.href, {
        method: policy.method ?? "GET",
        body: policy.body as BodyInit | undefined,
        headers: { ...(policy.headers ?? {}), ...(policy.accept ? { accept: policy.accept } : {}) },
        // Follow only where a browser is doing the following and there is nothing else it could do; everywhere else
        // the redirect is read here and the next hop is validated before it is fetched.
        redirect: redirectMode(),
        signal: controller.signal,
      });
      const status = typeof response.status === "number" ? response.status : 200;
      // Where the browser landed, when it followed a redirect itself. A response that does not report one keeps the URL
      // that was asked for, so a caller's own fetch implementation still answers.
      const landed = ((): URL => {
        try {
          const reported = typeof response.url === "string" ? response.url : "";
          return reported ? new URL(reported) : currentUrl;
        } catch {
          return currentUrl;
        }
      })();
      if (status >= 300 && status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location) return { response, body: null, finalUrl: currentUrl };
        if (redirects >= maxRedirects) {
          throw new ResuxGuardedUrlError("too_many_redirects", messages.tooManyRedirects, 502);
        }
        currentUrl = new URL(location, currentUrl);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return { response, body: null, finalUrl: currentUrl };
      }
      // A real Response reads as bytes; a duck-typed one that only offers text() is read as text, so a caller's own
      // fetch implementation keeps working.
      const raw = typeof response.arrayBuffer === "function"
        ? new Uint8Array(await response.arrayBuffer())
        : new TextEncoder().encode(await response.text());
      if (raw.byteLength > policy.maxBytes) {
        throw new ResuxGuardedUrlError("too_large", messages.tooLarge(policy.maxBytes), 413);
      }
      return { response, body: raw, finalUrl: landed };
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new ResuxGuardedUrlError("timeout", messages.timeout(policy.timeoutMs), 504);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  throw new ResuxGuardedUrlError("too_many_redirects", messages.tooManyRedirects, 502);
}
