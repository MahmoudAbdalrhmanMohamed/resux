import type { HalalResponseBodyKind } from "./responseScan.js";

/**
 * Why a response was withheld, and the words that say so.
 *
 * A 451 used to say one thing for every refusal: that the response "did not pass the Resux halal compliance check".
 * For a body that was never checked because it was too large to inspect, that is a false accusation of haram content -
 * an ordinary 600 KB list endpoint came back carrying a religious-compliance message. The refusal now names what
 * actually happened: a rule matched, the body was over the scan limit, or the policy could not be loaded.
 */
export type HalalRefusalReason = "content" | "content_too_large" | "halal_config_error";

export interface HalalRefusal {
  reason: HalalRefusalReason;
  /** The configured scan limit in characters, for `content_too_large`. */
  limit?: number;
  /** The withheld body's length in characters, for `content_too_large`. */
  characters?: number;
}

export interface HalalRefusalResponse {
  contentType: string;
  /** The code a JSON client reads. */
  error: string;
  body: string;
}

const CONTENT_MESSAGE = "This response was withheld because it did not pass the Resux halal compliance check.";

function count(value: number): string {
  return value.toLocaleString("en-US");
}

function htmlDocument(message: string): string {
  return "<!doctype html><html><head><meta charset=\"utf-8\"><title>Content unavailable</title></head>" +
    "<body><main><h1>Content unavailable</h1>" +
    `<p>${message}</p>` +
    "</main></body></html>";
}

function describe(refusal: HalalRefusal): { error: string; message: string } {
  if (refusal.reason === "content_too_large") {
    return {
      error: "content_too_large_to_scan",
      message:
        `This response was withheld because its body is ${count(refusal.characters ?? 0)} characters, over the ` +
        `${count(refusal.limit ?? 0)}-character limit for the halal response scan. The content was not judged: it ` +
        "was too large to inspect. Raise halalAI.runtimeScanMaxCharacters in the project's halal policy to scan " +
        "larger bodies.",
    };
  }
  if (refusal.reason === "halal_config_error") {
    return {
      error: "halal_config_error",
      // The gate still withholds; the words now say what to fix. "Could not be loaded" with no file named reads as a
      // framework fault, and the fix is usually a project with no policy file at all.
      message:
        "This response was withheld because the project's halal policy could not be loaded, so the response was not " +
        "checked. The policy is the halal block in resux.config.ts/.js/.mjs, or a resux.halal.config.ts/.js/.mjs " +
        "beside it: adding that file, or fixing the error in it, resolves this. The server log names what stopped it " +
        "loading.",
    };
  }
  return { error: "content_withheld", message: CONTENT_MESSAGE };
}

/** @internal */
export function formatHalalRefusal(
  kind: HalalResponseBodyKind,
  refusal: HalalRefusal = { reason: "content" },
): HalalRefusalResponse {
  const { error, message } = describe(refusal);
  if (kind === "html") {
    return { contentType: "text/html; charset=utf-8", error, body: htmlDocument(message) };
  }
  if (kind === "json") {
    return { contentType: "application/json; charset=utf-8", error, body: JSON.stringify({ error, message }) };
  }
  return {
    contentType: "text/plain; charset=utf-8",
    error,
    body: refusal.reason === "content" ? "Content unavailable: withheld by the Resux halal compliance check." : `Content unavailable: ${message}`,
  };
}
