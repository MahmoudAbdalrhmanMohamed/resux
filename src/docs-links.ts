/**
 * Where a Resux message sends someone for the documentation.
 *
 * The docs are published from the resux-docs repository on GitHub Pages. Every user-facing message used to point at
 * a domain that did not resolve, so a user who hit a Halal Core or resumability error was sent to a dead link.
 * If the project ever puts a domain in front of the docs, this constant is the one place to change.
 */
export const RESUX_DOCS_BASE = "https://mahmoudabdalrhmanmohamed.github.io/resux-docs";

/** The full documentation URL for a guide path, e.g. resuxDocsUrl("/guide/getting-started"). */
export function resuxDocsUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${RESUX_DOCS_BASE}${normalized}`;
}
