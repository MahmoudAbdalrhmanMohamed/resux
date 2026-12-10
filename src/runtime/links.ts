import { trimTrailingSlashes } from "../core/text.js";
// Active-link state for <ResuxLink>. The server renderer marks the link while it writes the
// anchor, and the client runtime re-marks it after a navigation that keeps the layout in place,
// so both sides agree on what "active" means. The client keeps a plain-JS copy of
// resolveActiveLinkState in client-source/part-05.ts; keep the two in step.

export const RESUX_ACTIVE_LINK_CLASS = "resux-link-active";
export const RESUX_ACTIVE_LINK_ATTRIBUTE = "data-rx-link-active";
export const RESUX_ACTIVE_LINK_CURRENT = "page";

export interface ActiveLinkState {
  active: boolean;
  exact: boolean;
}

const LINK_BASE_ORIGIN = "https://resux.local";
const INACTIVE_LINK_STATE: ActiveLinkState = { active: false, exact: false };

function normalizeLinkPathname(value: string): string {
  const pathname = String(value || "/").split("?")[0].split("#")[0];
  if (!pathname || pathname === "/") {
    return "/";
  }
  const trimmed = trimTrailingSlashes(pathname);
  return trimmed || "/";
}

/**
 * Says whether an href points at the current route.
 *
 * `active` covers the route itself and the routes nested under it, so a link to `/blog` stays
 * active on `/blog/post-1`; the root path only matches itself. `exact` is the route itself, which
 * is what earns `aria-current="page"`. Query strings and hashes take no part in the match, so a
 * link does not flicker off when a page adds a parameter of its own.
 */
export function resolveActiveLinkState(href: string, currentPath: string): ActiveLinkState {
  const target = String(href ?? "").trim();
  if (!target || target.startsWith("#") || target.startsWith("//")) {
    return INACTIVE_LINK_STATE;
  }
  const current = normalizeLinkPathname(currentPath);
  let url: URL;
  try {
    url = new URL(target, LINK_BASE_ORIGIN + current);
  } catch {
    return INACTIVE_LINK_STATE;
  }
  if (url.origin !== LINK_BASE_ORIGIN) {
    return INACTIVE_LINK_STATE;
  }
  const linkPathname = normalizeLinkPathname(url.pathname);
  const exact = linkPathname === current;
  return { active: exact || (linkPathname !== "/" && current.startsWith(`${linkPathname}/`)), exact };
}
