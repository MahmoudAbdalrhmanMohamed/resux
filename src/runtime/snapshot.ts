import { createHash } from "node:crypto";

/**
 * A persisted display value a page wants correct before first paint. The declaration names the storage key, the dot
 * path inside the stored JSON, and the element that shows it. The element's server-rendered text is the fallback: a
 * missing key, unreadable storage or a value of the wrong shape leaves it exactly as the server wrote it.
 */
export interface SnapshotEntry {
  key: string;
  path: string;
  target: string;
}

/** The JSON block a page carries when it declares snapshot entries. Its presence is the marker. */
export const SNAPSHOT_JSON_ID = "__rx_snapshot";
export const SNAPSHOT_FORMAT = 1;

const IDENTIFIER_SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * Validates what a page declared. A malformed entry is dropped rather than emitted: the program cannot use it, and a
 * page that carries it would pay bytes for a no-op.
 */
export function normalizeSnapshotEntries(raw: unknown): SnapshotEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: SnapshotEntry[] = [];
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== "object") {
      continue;
    }
    const { key, path, target } = candidate as Record<string, unknown>;
    if (typeof key !== "string" || !key.trim() || key.length > 200) {
      continue;
    }
    if (typeof path !== "string" || !path.trim()) {
      continue;
    }
    const segments = path.split(".");
    // A segment that names a prototype member walks the prototype chain rather than the stored object, so it is not
    // a path into the app's own data.
    if (!segments.every((segment) => IDENTIFIER_SEGMENT.test(segment))
      || segments.includes("__proto__")
      || segments.includes("constructor")) {
      continue;
    }
    if (typeof target !== "string" || !target.trim() || target.length > 200) {
      continue;
    }
    entries.push({ key, path, target });
  }
  return entries;
}

/** App entries first, then page entries, with a page entry replacing an app entry that targets the same element. */
export function mergeSnapshotEntries(appEntries: SnapshotEntry[], pageEntries: SnapshotEntry[]): SnapshotEntry[] {
  if (appEntries.length === 0) {
    return pageEntries;
  }
  if (pageEntries.length === 0) {
    return appEntries;
  }
  const pageTargets = new Set(pageEntries.map((entry) => entry.target));
  return [...appEntries.filter((entry) => !pageTargets.has(entry.target)), ...pageEntries];
}

/** Escapes the characters that could end the script element or the JSON parse early. */
function escapeJsonForScript(json: string): string {
  return json
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * The program, identical on every page that declares a snapshot, so one CSP hash covers it. It runs at the end of the
 * body, where every declared target is already parsed. Inline, not deferred and not a module: a deferred script runs
 * after the document is parsed but a module can run after paint, and this has to finish before paint to be worth
 * anything. Nothing is attached to any element, and the only listener is for a bfcache return.
 */
export function getStaticSnapshotSource(): string {
  return [
    '(function(){var e=document.getElementById("' + SNAPSHOT_JSON_ID + '");if(!e)return;var d;try{d=JSON.parse(e.textContent)}catch(_){return}',
    'if(!d||!d.e||d.v!==' + SNAPSHOT_FORMAT + ")return;",
    "function r(){var c=Object.create(null);for(var i=0;i<d.e.length;i++){var s=d.e[i],v;if(!(s.k in c)){v=void 0;try{var w=localStorage.getItem(s.k);v=w===null?void 0:JSON.parse(w)}catch(_){}c[s.k]=v}v=c[s.k];",
    'var p=s.p.split("."),j;for(j=0;j<p.length;j++){if(v===null||typeof v!=="object"){v=void 0;break}v=v[p[j]]}',
    'if(typeof v!=="string"&&typeof v!=="number"&&typeof v!=="boolean")continue;',
    // One entry with a selector this document cannot parse costs only itself: without this guard the throw would end
    // the loop and leave every later entry on its server value.
    'var t;try{t=document.querySelector(s.t)}catch(_){continue}if(t)t.textContent=String(v)}}',
    'r();addEventListener("pageshow",function(ev){if(ev.persisted)r()})})();',
  ].join("");
}

function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The script source a page emits, or "" when it declares nothing. */
export function renderSnapshotBlock(entries: SnapshotEntry[], nonce?: string): string {
  if (entries.length === 0) {
    return "";
  }
  const payload = escapeJsonForScript(JSON.stringify({
    v: SNAPSHOT_FORMAT,
    e: entries.map((entry) => ({ k: entry.key, p: entry.path, t: entry.target })),
  }));
  // The program runs under the same nonce the resume bootstrap gets. Without it a nonce-based CSP blocks it and the
  // feature is silently dead, which is the failure mode that costs the most to find.
  const nonceAttribute = nonce ? ` nonce="${escapeAttributeValue(nonce)}"` : "";
  return `<script type="application/json" id="${SNAPSHOT_JSON_ID}"${nonceAttribute}>${payload}</script>`
    + `<script${nonceAttribute}>${getStaticSnapshotSource()}</script>`;
}

/** The `script-src` hash source for the snapshot program. An app that declares no snapshot entry never emits it. */
export function getSnapshotCspHash(): string {
  const digest = createHash("sha256").update(getStaticSnapshotSource(), "utf8").digest("base64");
  return `'sha256-${digest}'`;
}

/**
 * Who else owns a declared target's text. The snapshot program writes the stored value before first paint, and then
 * the runtime can put the server's value back: an island hydrates its own container from the props it resumed with,
 * and a text binding is patched in place from the state it resumed with. Either way the stored value is reverted, so
 * the page has to know rather than find out in the console.
 */
export type SnapshotTargetOwner = "island" | "text-binding" | "unchecked";

export interface SnapshotTargetConflict {
  /** The selector the page declared. */
  target: string;
  owner: SnapshotTargetOwner;
  /** The island's name, when the owner is an island. */
  island?: string;
}

const TRAILING_ID = /(?:^|[\s>+~])(?:[A-Za-z][A-Za-z0-9-]*)?#([A-Za-z][A-Za-z0-9_-]*)$/;
const TAG_AT = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/y;
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title"]);

function readHtmlAttribute(attributes: string, name: string): string | undefined {
  const pattern = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'\`=<>]+))`, "i");
  const match = pattern.exec(attributes);
  if (!match) {
    return undefined;
  }
  return match[1] ?? match[2] ?? match[3] ?? "";
}

/**
 * The `#id` a selector ends with, which is the part that can be resolved against the output. A compound selector keeps
 * its trailing id (`span#badge`, `#panel #badge`); the rest of the selector is not verified here.
 */
export function resolveSnapshotTargetId(selector: string): string | undefined {
  const match = TRAILING_ID.exec(selector.trim());
  return match ? match[1] : undefined;
}

/** Where each `id="<id>"` starts in the document. */
function idOccurrences(html: string, id: string): number[] {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\sid\\s*=\\s*(?:"${escaped}"|'${escaped}')`, "gi");
  const found: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    found.push(match.index);
  }
  return found;
}

function readTagAt(html: string, index: number): { name: string; attributes: string; end: number } | undefined {
  TAG_AT.lastIndex = index;
  const match = TAG_AT.exec(html);
  if (!match || match[1] === "/") {
    return undefined;
  }
  return { name: match[2].toLowerCase(), attributes: match[3] ?? "", end: index + match[0].length };
}

/** True when the offset sits inside a script, style, textarea or title body, where a tag is text. */
function insideRawText(html: string, offset: number): boolean {
  for (const name of RAW_TEXT_ELEMENTS) {
    let opens = 0;
    for (let index = html.indexOf(`<${name}`, 0); index >= 0 && index < offset; index = html.indexOf(`<${name}`, index + 1)) {
      opens += 1;
    }
    if (opens === 0) {
      continue;
    }
    let closes = 0;
    for (let index = html.indexOf(`</${name}`, 0); index >= 0 && index < offset; index = html.indexOf(`</${name}`, index + 1)) {
      closes += 1;
    }
    if (opens > closes) {
      return true;
    }
  }
  return false;
}

/** The open elements above this one, innermost first, as attribute strings. */
function ancestorAttributes(html: string, tagStart: number): string[] {
  const ancestors: string[] = [];
  const skip = new Map<string, number>();
  let cursor = tagStart;
  while (cursor > 0) {
    const open = html.lastIndexOf("<", cursor - 1);
    if (open < 0) {
      break;
    }
    TAG_AT.lastIndex = open;
    const match = TAG_AT.exec(html);
    if (!match) {
      cursor = open;
      continue;
    }
    const name = match[2].toLowerCase();
    if (match[1] === "/") {
      skip.set(name, (skip.get(name) ?? 0) + 1);
      cursor = open;
      continue;
    }
    const pending = skip.get(name) ?? 0;
    if (pending > 0) {
      skip.set(name, pending - 1);
      cursor = open;
      continue;
    }
    if (!VOID_ELEMENTS.has(name)) {
      ancestors.push(match[3] ?? "");
    }
    cursor = open;
  }
  return ancestors;
}

function hasBindingAttribute(attributes: string): boolean {
  return readHtmlAttribute(attributes, "data-rx-text") !== undefined
    || readHtmlAttribute(attributes, "data-rx-text-host") !== undefined;
}

/** A binding inside the element's own subtree: writing textContent over it would drop the node the runtime patches. */
function subtreeHasBinding(html: string, element: { name: string; end: number }): boolean {
  if (VOID_ELEMENTS.has(element.name)) {
    return false;
  }
  let depth = 1;
  let cursor = element.end;
  while (cursor < html.length) {
    const next = html.indexOf("<", cursor);
    if (next < 0) {
      return false;
    }
    TAG_AT.lastIndex = next;
    const match = TAG_AT.exec(html);
    if (!match) {
      cursor = next + 1;
      continue;
    }
    const name = match[2].toLowerCase();
    if (match[1] === "/") {
      if (name === element.name) {
        depth -= 1;
        if (depth === 0) {
          return false;
        }
      }
      cursor = next + match[0].length;
      continue;
    }
    if (hasBindingAttribute(match[3] ?? "")) {
      return true;
    }
    if (!VOID_ELEMENTS.has(name) && !RAW_TEXT_ELEMENTS.has(name)) {
      depth += 1;
    }
    cursor = next + match[0].length;
  }
  return false;
}

/**
 * Finds the declared targets that the runtime also owns: one inside a server-rendered island container, and one that
 * is, or contains, a `data-rx-text` binding node. The snapshot is for display values in static markup; a value the
 * runtime patches has to come from the state the runtime resumed with.
 *
 * The work is per target, not per document: locate each declared target, then inspect that element and its ancestors.
 * A target the selector cannot resolve is reported as unchecked rather than passed over in silence.
 */
export function findSnapshotTargetConflicts(html: string, entries: SnapshotEntry[]): SnapshotTargetConflict[] {
  if (!html || entries.length === 0) {
    return [];
  }
  const conflicts = new Map<string, SnapshotTargetConflict>();
  for (const entry of entries) {
    const id = resolveSnapshotTargetId(entry.target);
    if (!id) {
      conflicts.set(entry.target, { target: entry.target, owner: "unchecked" });
      continue;
    }
    for (const offset of idOccurrences(html, id)) {
      if (insideRawText(html, offset)) {
        continue;
      }
      const tagStart = html.lastIndexOf("<", offset);
      const element = tagStart >= 0 ? readTagAt(html, tagStart) : undefined;
      if (!element || readHtmlAttribute(element.attributes, "id") !== id) {
        continue;
      }
      if (hasBindingAttribute(element.attributes) || subtreeHasBinding(html, element)) {
        conflicts.set(entry.target, { target: entry.target, owner: "text-binding" });
        break;
      }
      const island = readHtmlAttribute(element.attributes, "data-rx-vue-island")
        ?? ancestorAttributes(html, tagStart)
          .map((attributes) => readHtmlAttribute(attributes, "data-rx-vue-island"))
          .find((value) => value !== undefined);
      if (island !== undefined) {
        conflicts.set(entry.target, { target: entry.target, owner: "island", island });
        break;
      }
    }
  }
  const reported: SnapshotTargetConflict[] = [];
  for (const entry of entries) {
    const conflict = conflicts.get(entry.target);
    if (conflict && !reported.includes(conflict)) {
      reported.push(conflict);
    }
  }
  return reported;
}
