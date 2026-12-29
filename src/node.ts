import type { OutgoingHttpHeaders, ServerResponse } from "node:http";
import {
  createResuxNodeHandler as createCliResuxNodeHandler,
  type ResuxNodeHandlerOptions,
} from "./server/runtime.js";

export type { ResuxNodeHandlerOptions } from "./server/runtime.js";
export { publicAssetRangeResponse, servePublicAssetRange, publicAssetRoots } from "./public-assets/serve.js";
export type { RangedAssetEvent } from "./public-assets/serve.js";

const GENERATED_IMAGE_PREFIX = "/_resux/generated/images/";
const GENERATED_VIDEO_PREFIX = "/_resux/generated/videos/";
const STATELESS_IMAGE_PATH = "/__resux/image";
const STATELESS_VIDEO_PATH = "/__resux/video";
const CACHE_BOOLEAN_TRUE = new Set(["true", "1", "yes", "on"]);
const CACHE_BOOLEAN_FALSE = new Set(["false", "0", "off", "no"]);
const CACHE_UNIT_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 24 * 60 * 60,
  w: 7 * 24 * 60 * 60,
};

function positiveRoundedSeconds(value: number): number | undefined {
  return Number.isFinite(value) && value > 0
    ? Math.max(1, Math.round(value))
    : undefined;
}

function parseCacheMaxAgeSeconds(value: string | null): number | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || CACHE_BOOLEAN_FALSE.has(normalized)) {
    return undefined;
  }
  if (CACHE_BOOLEAN_TRUE.has(normalized)) {
    return 24 * 60 * 60;
  }

  const numericSeconds = positiveRoundedSeconds(Number(normalized));
  if (numericSeconds) {
    return numericSeconds;
  }

  const duration = /^(\d+)\s*([smhdw])$/.exec(normalized);
  if (!duration) {
    return undefined;
  }

  const amount = Number(duration[1]);
  const unitSeconds = CACHE_UNIT_SECONDS[duration[2] ?? ""];
  return unitSeconds ? positiveRoundedSeconds(amount * unitSeconds) : undefined;
}

function isStatelessDeploymentRuntime(): boolean {
  return Boolean(
    process.env.VERCEL
    || process.env.VERCEL_ENV
    || process.env.AWS_LAMBDA_FUNCTION_NAME
    || process.env.LAMBDA_TASK_ROOT
    || process.env.NETLIFY,
  );
}

function resolveStatelessGeneratedMediaRequest(rawUrl: string | undefined): {
  url: string;
  maxAgeSeconds: number;
} | null {
  if (!rawUrl) {
    return null;
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(rawUrl, "https://resux.invalid");
  } catch {
    return null;
  }

  const cacheValue = requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c");
  const maxAgeSeconds = parseCacheMaxAgeSeconds(cacheValue);
  if (!maxAgeSeconds) {
    return null;
  }

  const hasSource = Boolean(
    requestUrl.searchParams.get("src")
    || requestUrl.searchParams.get("url")
    || requestUrl.searchParams.get("original"),
  );
  if (!hasSource) {
    return null;
  }

  if (requestUrl.pathname.startsWith(GENERATED_IMAGE_PREFIX)) {
    requestUrl.pathname = STATELESS_IMAGE_PATH;
  } else if (requestUrl.pathname.startsWith(GENERATED_VIDEO_PREFIX)) {
    requestUrl.pathname = STATELESS_VIDEO_PATH;
  } else {
    return null;
  }

  return {
    url: `${requestUrl.pathname}${requestUrl.search}`,
    maxAgeSeconds,
  };
}

/**
 * Whether the handler has already said this response must not be stored anywhere.
 *
 * The runtime decides that per request - the answer to a media fetch that carried the visitor's credentials is the
 * visitor's, not the public's - and this wrapper's job is to add a CDN directive to an answer that may be shared. It
 * must never overrule a `no-store` with a public one, so the handler's own directive is read before anything is added.
 */
function responseRefusesCaching(response: ServerResponse, writeHeadArgs: any[]): boolean {
  const supplied = typeof writeHeadArgs[0] === "string" ? writeHeadArgs[1] : writeHeadArgs[0];
  if (supplied && typeof supplied === "object" && !Array.isArray(supplied)) {
    for (const [name, value] of Object.entries(supplied as Record<string, unknown>)) {
      if (
        name.toLowerCase() === "cache-control"
        && typeof value === "string"
        && value.trim().toLowerCase().startsWith("no-store")
      ) {
        return true;
      }
    }
  }
  const set = response.getHeader?.("cache-control");
  const setValue = Array.isArray(set) ? set.join(",") : set;
  return typeof setValue === "string" && setValue.trim().toLowerCase().startsWith("no-store");
}

function withGeneratedMediaCacheHeaders(
  response: ServerResponse,
  maxAgeSeconds: number,
): void {
  const originalWriteHead = response.writeHead.bind(response) as (...args: any[]) => ServerResponse;
  const cacheControl = `public, max-age=${maxAgeSeconds}, s-maxage=${maxAgeSeconds}`;
  const cdnCacheControl = `public, max-age=${maxAgeSeconds}`;
  const overrides: OutgoingHttpHeaders = {
    "cache-control": cacheControl,
    "cdn-cache-control": cdnCacheControl,
    "vercel-cdn-cache-control": cdnCacheControl,
    "x-resux-cache": "stateless",
  };

  response.writeHead = ((statusCode: number, ...args: any[]) => {
    if (statusCode >= 200 && statusCode < 300 && !responseRefusesCaching(response, args)) {
      if (typeof args[0] === "string") {
        if (args[1] && typeof args[1] === "object" && !Array.isArray(args[1])) {
          args[1] = { ...args[1], ...overrides };
        } else if (!args[1]) {
          args[1] = { ...overrides };
        }
      } else if (args[0] && typeof args[0] === "object" && !Array.isArray(args[0])) {
        args[0] = { ...args[0], ...overrides };
      } else if (!args[0]) {
        args[0] = { ...overrides };
      } else {
        for (const [name, value] of Object.entries(overrides)) {
          if (value !== undefined) {
            response.setHeader(name, value as string | number | readonly string[]);
          }
        }
      }
    }

    return originalWriteHead(statusCode, ...args);
  }) as ServerResponse["writeHead"];
}

export function createResuxNodeHandler(options: ResuxNodeHandlerOptions = {}) {
  const handler = createCliResuxNodeHandler(options);

  if (!isStatelessDeploymentRuntime()) {
    return handler;
  }

  return (request: Parameters<typeof handler>[0], response: Parameters<typeof handler>[1]): void => {
    const rewritten = resolveStatelessGeneratedMediaRequest(request.url);
    if (rewritten) {
      request.url = rewritten.url;
      withGeneratedMediaCacheHeaders(response, rewritten.maxAgeSeconds);
    }
    handler(request, response);
  };
}
