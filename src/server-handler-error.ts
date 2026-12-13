export interface ServerHandlerErrorResponse {
  statusCode: number;
  statusMessage: string;
  body: string;
}

const REASON_PHRASES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  410: "Gone",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Entity",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
  508: "Loop Detected",
};

/**
 * The HTTP status a thrown error asks for. `createError({ statusCode: 404 })` and `showError({ statusCode: 403 })`
 * carry their own status; anything else is an internal error. Pages used to answer 500 whatever the error said.
 */
export function resolveErrorStatusCode(error: unknown): number {
  const statusCode = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
  return typeof statusCode === "number" && Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599
    ? statusCode
    : 500;
}

/** The reason phrase for a resolved error status, so a 404 page says "Not Found" rather than "Internal Server Error". */
export function resolveErrorStatusMessage(statusCode: number): string {
  return REASON_PHRASES[statusCode] ?? (statusCode >= 500 ? "Internal Server Error" : "Request Error");
}

/**
 * Turns an error thrown by a server handler into a response when it carries an HTTP status (for example from
 * `createError({ statusCode: 404 })`). Returns null for any other error so the caller keeps its 500 path.
 * A 4xx body includes the error message and data; a 5xx body never includes them, so internal details stay private.
 */
export function createServerHandlerErrorResponse(error: unknown): ServerHandlerErrorResponse | null {
  if (!(error instanceof Error)) {
    return null;
  }
  const { statusCode, statusMessage, data } = error as Error & { statusCode?: unknown; statusMessage?: unknown; data?: unknown };
  if (typeof statusCode !== "number" || !Number.isInteger(statusCode) || statusCode < 400 || statusCode > 599) {
    return null;
  }
  const message = typeof statusMessage === "string" && statusMessage.length > 0
    ? statusMessage
    : REASON_PHRASES[statusCode] ?? (statusCode >= 500 ? "Server Error" : "Request Error");
  const payload: Record<string, unknown> = { statusCode, statusMessage: message };
  if (statusCode < 500) {
    payload.message = error.message;
    if (data !== undefined) {
      payload.data = data;
    }
  }
  return { statusCode, statusMessage: message, body: JSON.stringify(payload) };
}
