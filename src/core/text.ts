/**
 * Trailing-run trims, written as backward scans.
 *
 * The obvious alternative, a pattern matching a run of slashes anchored at the end of the string, is quadratic: the
 * pattern is not anchored at the start, so at every position the engine consumes the whole remaining run and then fails
 * the end anchor, which is O(n) work at each of n positions. A pathname or a host arrives from outside, so a long run is
 * not hypothetical: the client router trims `location.pathname`, and a path with thousands of trailing slashes costs
 * milliseconds per call and worse as the run grows.
 *
 * These return exactly what the patterns returned, including the empty string when the value is all run.
 */

const SLASH = 47;
const BACKSLASH = 92;
const DOT = 46;

function trimTrailingRun(
  value: string,
  isRunCharacter: (code: number) => boolean,
): string {
  let end = value.length;
  while (end > 0 && isRunCharacter(value.charCodeAt(end - 1))) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function trimTrailingSlashes(value: string): string {
  return trimTrailingRun(value, (code) => code === SLASH);
}

/** Slashes and backslashes, for build paths that arrive from either platform. */
export function trimTrailingSeparators(value: string): string {
  return trimTrailingRun(value, (code) => code === SLASH || code === BACKSLASH);
}

export function trimTrailingDots(value: string): string {
  return trimTrailingRun(value, (code) => code === DOT);
}

const SUPPORT_FILE_SUFFIX = 7; // ".global", ".client" and ".server" are all seven characters.

/**
 * Strips a repeated run of `.global`, `.client` and `.server` from the end of a support-file base name, so
 * `auth.global.client` reads `auth`. Written as a backward scan for the same reason as the trims above: the pattern it
 * replaces was not anchored at the start, so at every position the engine consumed the whole remaining run and then
 * failed the anchor. A basename is capped by the filesystem, so this is class consistency rather than a speed a project
 * would notice, and nothing here should be reported as one.
 */
export function trimSupportFileSuffixes(value: string): string {
  let end = value.length;
  while (end >= SUPPORT_FILE_SUFFIX) {
    const start = end - SUPPORT_FILE_SUFFIX;
    const suffix = value.slice(start, end);
    if (suffix !== ".global" && suffix !== ".client" && suffix !== ".server") {
      break;
    }
    end = start;
  }
  return end === value.length ? value : value.slice(0, end);
}

function trimLeadingRun(
  value: string,
  isRunCharacter: (code: number) => boolean,
): string {
  let start = 0;
  while (start < value.length && isRunCharacter(value.charCodeAt(start))) {
    start += 1;
  }
  return start === 0 ? value : value.slice(start);
}

export function trimLeadingSlashes(value: string): string {
  return trimLeadingRun(value, (code) => code === SLASH);
}

/** Both ends, for the breadcrumb path that builds a JSON-LD url. */
export function trimSurroundingSlashes(value: string): string {
  return trimTrailingSlashes(trimLeadingSlashes(value));
}

/**
 * Orders strings by UTF-16 code unit, which is what a bare `.sort()` does and what a reader does not expect.
 *
 * Two copies of this lived in the halal scanners, one in `scanner/scanContent.ts` for directory listings and one in
 * `runtime/serializeRuntimeContent.ts` for serialized keys. They were identical, and a bare `.sort()` next to either
 * would have read as alphabetical while ordering by code unit, so it lives here once and both callers import it.
 *
 * The client runtime carries its own copy (`client-source/part-02.ts`): that file is emitted browser source
 * concatenated from parts and cannot import a Node module, so the two are not the same duplication.
 */
export function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
