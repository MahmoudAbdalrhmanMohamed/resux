import { existsSync, readFileSync } from "node:fs";

/**
 * A message catalog that cannot be used is not an error the framework can throw: the app has to
 * keep rendering, and every t() simply falls back to its key. That fallback looks exactly like
 * broken i18n, so the reason a catalog produced no messages is said once per file, naming the
 * path as configured and what was wrong with it.
 */
const warnedCatalogs = new Set<string>();

export function warnMessageCatalogOnce(filePath: string, reason: string): void {
  if (warnedCatalogs.has(filePath)) {
    return;
  }
  warnedCatalogs.add(filePath);
  console.warn(`[resux] i18n catalog "${filePath}" produced no messages: ${reason}. Check the messages entry in resux.config.ts and the file it points at.`);
}

/** Test hook: the warning is once per process, so a suite that checks it needs a clean slate. */
export function resetMessageCatalogWarnings(): void {
  warnedCatalogs.clear();
}

const LOCALE_CODE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})?$/i;

/**
 * Why a parsed catalog cannot serve as messages, or null when it can. Nested keys are supported
 * (a `nav.home` object), numbers and booleans are stringified by t(), and an empty string is a
 * deliberate translation, so none of those are problems.
 */
export function describeMessageCatalogProblem(value: unknown): string | null {
  if (Array.isArray(value)) {
    return "the file is a JSON array, expected an object of message keys";
  }
  if (value === null) {
    return "the file contains null, expected an object of message keys";
  }
  if (typeof value !== "object") {
    return `the file contains a ${typeof value}, expected an object of message keys`;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) {
    return "the file is an empty object";
  }

  const allObjects = entries.every(([, entry]) => entry !== null && typeof entry === "object" && !Array.isArray(entry));
  const localeLikeKeys = entries.every(([key]) => LOCALE_CODE.test(key));
  if (allObjects && localeLikeKeys) {
    return `the messages are nested under locale names (${entries.map(([key]) => key).join(", ")}); give the messages for one locale directly`;
  }

  const hasUsableValue = entries.some(([, entry]) => {
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      return true;
    }
    if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
      return Object.keys(entry as Record<string, unknown>).length > 0;
    }
    return false;
  });
  if (!hasUsableValue) {
    return "the file has no message values, only empty objects";
  }

  return null;
}

/** Reads and checks a JSON catalog. Every failure warns once and resolves to no messages. */
export function loadJsonMessageCatalog(cleanPath: string, configuredPath: string): Record<string, unknown> {
  if (!existsSync(cleanPath)) {
    warnMessageCatalogOnce(configuredPath, `the file does not exist (looked for ${cleanPath})`);
    return {};
  }

  let text: string;
  try {
    text = readFileSync(cleanPath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));
    warnMessageCatalogOnce(configuredPath, `the file could not be read (${code})`);
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnMessageCatalogOnce(configuredPath, `the file is not valid JSON (${message})`);
    return {};
  }

  const problem = describeMessageCatalogProblem(parsed);
  if (problem) {
    warnMessageCatalogOnce(configuredPath, problem);
    return {};
  }

  return parsed as Record<string, unknown>;
}
