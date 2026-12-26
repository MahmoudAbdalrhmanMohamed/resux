/**
 * Where a Resux message sends someone for the documentation.
 *
 * The canonical docs are published from the resux-docs repository on Vercel. Every user-facing message used to point at
 * a domain that did not resolve, so a user who hit a Halal Core or resumability error was sent to a dead link.
 * If the canonical host changes again, this constant is the one place to update user-facing messages.
 */
export const RESUX_DOCS_BASE = "https://resux-docs.vercel.app";

/** The full documentation URL for a guide path, e.g. resuxDocsUrl("/guide/getting-started"). */
export function resuxDocsUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${RESUX_DOCS_BASE}${normalized}`;
}
