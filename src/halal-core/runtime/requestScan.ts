import { findApplicationRootFromModule, loadProjectPolicy, type ResuxHalalPolicy } from "../config.js";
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
  /**
   * The directory this server was started for. Required, and not resolved here on purpose: the guard blanks the build's
   * own absolute paths out of a body before the rules read it, and the root that matters is the one the server runs
   * from. Resolving it from the framework's own module finds a different directory in a bundled deployment - which is
   * exactly the deployment the blanking exists for - so a caller that does not pass it is refused rather than scanned
   * against the wrong root.
   */
  appRoot: string;
  /** Skip the project config lookup (tests). */
  policy?: ResuxHalalPolicy;
  /** Bodies longer than this are not fully inspectable and are rejected. */
  maxContentCharacters?: number;
}

let defaultPolicyPromise: Promise<ResuxHalalPolicy> | null = null;
let defaultAppRoot: string | null = null;

/**
 * The app root a deployment belongs to, found from this module rather than from the working directory: the request scan
 * and the response scan have to enforce the same policy and read the same paths, and the response scan resolves its own
 * that way. Resolved once and kept, so both callers see one answer.
 */
function loadAppRoot(): string {
  defaultAppRoot ??= findApplicationRootFromModule() ?? process.cwd();
  return defaultAppRoot;
}

function loadDefaultPolicy(): Promise<ResuxHalalPolicy> {
  if (!defaultPolicyPromise) {
    // A rejected promise cached for the life of the process would keep scanning broken after the config is fixed,
    // so a failure clears the cache and the next call tries again.
    defaultPolicyPromise = loadProjectPolicy(loadAppRoot()).catch((error: unknown) => {
      defaultPolicyPromise = null;
      throw error;
    });
  }
  return defaultPolicyPromise;
}

export async function readHalalBody<T = unknown>(
  event: EventHandlerEvent,
  options: ReadHalalBodyOptions,
): Promise<T> {
  // The option is required in the type, and refused here for a caller the type cannot reach: a body scanned without the
  // server's own root is a body the rules read with the wrong paths blanked, and that is a rule applied to some bodies
  // and not others, which is the shape this guard exists to remove.
  // `options?.` rather than `options.`: the old call shape is `readHalalBody(event)` with no second argument at all, and
  // a caller the type cannot reach has to hear this refusal rather than a TypeError about reading a property of
  // undefined. A missing option is the case this check exists for, so it cannot assume the option object is there.
  const appRoot = (options as { appRoot?: unknown } | undefined)?.appRoot;
  if (typeof appRoot !== "string" || appRoot.length === 0) {
    throw new Error(
      "[resux-halal] readHalalBody needs the app root: call it as readHalalBody(event, { appRoot }) with the directory "
      + "this server was started for. The scan blanks the build's own paths out of a body before the rules read it, and "
      + "a root resolved from the framework's own module is a different directory in a bundled deployment, so a scan "
      + "without it would judge the body against paths it did not mean to read.",
    );
  }
  const body = await readBody<T>(event);
  const text =
    typeof body === "string"
      ? body
      : body === undefined || body === null
        ? ""
        : safeSerialize(body);

  // A request that declared a body but produced nothing readable has content that was never inspected. Reporting it
  // as absent would hand the handler an empty body and let the content through unscanned, which is the one outcome
  // this guard exists to prevent. The reader swallows a parse failure and falls back to a stream that is already
  // drained, so "no body" and "unreadable body" arrive here looking identical and only the request headers tell them
  // apart.
  if (!text && requestDeclaredBody(event)) {
    console.warn(
      `[resux-halal] request body for ${event.path} withheld: the request declared a body that could not be read, so it could not be inspected.`,
    );
    throw createError({
      statusCode: 451,
      statusMessage: "Unavailable For Legal Reasons",
      message:
        "The request body was withheld because it could not be read and therefore could not be inspected (halal_unreadable_body).",
    });
  }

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
        appRoot,
        maxContentCharacters: options.maxContentCharacters,
        // The ceiling counts the body, the same way the response scan reads it.
        bodyCharacters: text.length,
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

function requestDeclaredBody(event: EventHandlerEvent): boolean {
  const headers = (event as { node?: { req?: { headers?: Record<string, unknown> } } }).node?.req?.headers;
  if (!headers) {
    return false;
  }
  // Number() reads a header string and a number alike, so there is one branch here and not two.
  const length = Number(headers["content-length"]);
  if (Number.isFinite(length) && length > 0) {
    return true;
  }
  // A chunked upload carries no length up front, and it still carries a body.
  return typeof headers["transfer-encoding"] === "string" && headers["transfer-encoding"].length > 0;
}

// Returns "" when the value cannot be serialized, which reads here as "nothing to inspect". That is unreachable
// through the public reader: readBody yields a string or the output of JSON.parse, and a JSON.parse result always
// serializes. The declared-body check above is what keeps this honest if that ever stops being true, because a body
// that was sent and produced nothing readable is refused rather than passed on.
function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}
