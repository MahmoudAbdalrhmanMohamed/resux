import { loadProjectPolicy, type ResuxHalalPolicy } from "../config.js";
import { createError, readBody, type EventHandlerEvent } from "../../runtime/index.js";
import { evaluateHalalRuntimeContent } from "./guard.js";

/**
 * Request-body scanning for server handlers.
 *
 * `readHalalBody` is the halal-checked twin of `readBody`: the handler gets
 * the parsed body only after it passes the same keyword rules the build
 * uses. A blocked or review-required body throws a 451 error with a safe
 * message that never echoes the flagged content, so the handler never sees
 * it. Use it on endpoints that accept text from users or external systems.
 */

export interface ReadHalalBodyOptions {
  /** Skip the project config lookup (tests). */
  policy?: ResuxHalalPolicy;
  /** Bodies longer than this are not fully inspectable and are rejected. */
  maxContentCharacters?: number;
}

let defaultPolicyPromise: Promise<ResuxHalalPolicy> | null = null;

function loadDefaultPolicy(): Promise<ResuxHalalPolicy> {
  if (!defaultPolicyPromise) {
    // A rejected promise cached for the life of the process would keep scanning broken after the config is fixed,
    // so a failure clears the cache and the next call tries again.
    defaultPolicyPromise = loadProjectPolicy(process.cwd()).catch((error: unknown) => {
      defaultPolicyPromise = null;
      throw error;
    });
  }
  return defaultPolicyPromise;
}

export async function readHalalBody<T = unknown>(
  event: EventHandlerEvent,
  options: ReadHalalBodyOptions = {},
): Promise<T> {
  const body = await readBody<T>(event);
  const text =
    typeof body === "string"
      ? body
      : body === undefined || body === null
        ? ""
        : safeSerialize(body);

  if (text) {
    let policy: ResuxHalalPolicy;
    try {
      policy = options.policy ?? (await loadDefaultPolicy());
    } catch (error) {
      // The policy is unknown, so the body is withheld through the same refusal a flagged body gets. The loader has
      // cleared its cache, so the next request tries the config again.
      console.warn(
        `[resux-halal] halal_config_error: request body for ${event.path} withheld because the project's halal policy could not be loaded (${error instanceof Error ? error.message : String(error)}).`,
      );
      throw createError({
        statusCode: 451,
        statusMessage: "Unavailable For Legal Reasons",
        message:
          "The request body was withheld because the Resux halal policy could not be loaded (halal_config_error).",
      });
    }
    const decision = await evaluateHalalRuntimeContent(
      { kind: "user_content", route: event.path, text },
      {
        policy,
        ai: { enabled: false },
        maxContentCharacters: options.maxContentCharacters,
      },
    );

    if (decision.status === "blocked" || decision.status === "review_required") {
      console.warn(
        `[resux-halal] request body for ${event.path} withheld (status: ${decision.status}, categories: ${decision.categories.join(", ") || "none"}).`,
      );
      throw createError({
        statusCode: 451,
        statusMessage: "Unavailable For Legal Reasons",
        message:
          "The request body was withheld because it did not pass the Resux halal compliance check.",
      });
    }
    if (decision.status === "warning") {
      console.warn(
        `[resux-halal] request body for ${event.path} accepted with warning (categories: ${decision.categories.join(", ") || "none"}).`,
      );
    }
  }

  return body;
}

// An empty string here is not a fail-open: readHalalBody reads the body with readBody, which returns either the
// result of JSON.parse or the raw string, and both serialize. A body that cannot be serialized would need a reader
// other than readBody to reach this, and if one is ever added the empty string becomes a body that was never
// inspected, so the catch is the place to look first.
function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}
