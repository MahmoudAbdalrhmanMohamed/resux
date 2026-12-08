/**
 * The header map a render carries for useRequestHeaders(). HTTP header names are lowercase on the wire (HTTP/2
 * requires it, Node lowercases HTTP/1.1), and a repeated header arrives as an array from Node, so both are folded
 * into the one shape a page reads: a lowercase name and a single string, with repeats joined by ", ".
 *
 * One implementation for both the server that receives the request and the runtime that renders it: two copies had
 * already drifted, one joining an array and one dropping it, which made the same request read differently depending
 * on which path built the map.
 */
export function normalizeRequestHeaders(
  headers?: Record<string, string | string[] | undefined>,
): Record<string, string> {
  if (!headers) {
    return {};
  }
  const normalized: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      normalized[name.toLowerCase()] = value;
    } else if (Array.isArray(value)) {
      normalized[name.toLowerCase()] = value.join(", ");
    }
  }
  return normalized;
}
