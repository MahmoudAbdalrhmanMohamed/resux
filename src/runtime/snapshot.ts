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

const SIMPLE_ID_SELECTOR = /^#([A-Za-z][A-Za-z0-9_-]*)$/;
const HTML_TAG = /<(\/?)([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
// A target is resolved against the rendered output, so a selector this cannot resolve is reported as unknown rather
// than guessed at.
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
 * Finds the declared targets that the runtime also owns: one inside a server-rendered island container, and one that
 * is, or contains, a `data-rx-text` binding node. The snapshot is for display values in static markup; a value the
 * runtime patches has to come from the state the runtime resumed with.
 */
export function findSnapshotTargetConflicts(html: string, entries: SnapshotEntry[]): SnapshotTargetConflict[] {
  if (!html || entries.length === 0) {
    return [];
  }
  const targets = new Map<string, SnapshotEntry>();
  const conflicts = new Map<string, SnapshotTargetConflict>();
  for (const entry of entries) {
    const simple = SIMPLE_ID_SELECTOR.exec(entry.target.trim());
    if (simple) {
      targets.set(simple[1], entry);
    } else {
      // The program resolves any selector with `document.querySelector`, so these are legal declarations. Nothing here
      // can resolve them against the output, and saying nothing would be the silence this check exists to end.
      conflicts.set(entry.target, { target: entry.target, owner: "unchecked" });
    }
  }
  // Declared order, so the report reads the way the page declared it.
  const inDeclaredOrder = (): SnapshotTargetConflict[] => {
    const reported: SnapshotTargetConflict[] = [];
    for (const entry of entries) {
      const conflict = conflicts.get(entry.target);
      if (conflict && !reported.includes(conflict)) {
        reported.push(conflict);
      }
    }
    return reported;
  };
  if (targets.size === 0) {
    return inDeclaredOrder();
  }
  const open: { tag: string; island?: string }[] = [];
  const openTargets: { id: string; depth: number }[] = [];
  let rawTextDepth = -1;
  HTML_TAG.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HTML_TAG.exec(html)) !== null) {
    const closing = match[1] === "/";
    const tag = match[2].toLowerCase();
    const attributes = match[3] ?? "";
    if (rawTextDepth >= 0) {
      // Inside a script, style, textarea or title, a `<` is text until the element closes.
      if (closing && tag === open[rawTextDepth]?.tag) {
        open.length = rawTextDepth;
        openTargets.length = openTargets.filter((target) => target.depth < rawTextDepth).length;
        rawTextDepth = -1;
      }
      continue;
    }
    if (closing) {
      let index = -1;
      for (let position = open.length - 1; position >= 0; position -= 1) {
        if (open[position].tag === tag) {
          index = position;
          break;
        }
      }
      if (index >= 0) {
        open.length = index;
        openTargets.length = openTargets.filter((target) => target.depth <= index).length;
      }
      continue;
    }
    const currentIsland = [...open].reverse().find((element) => element.island)?.island;
    const id = readHtmlAttribute(attributes, "id");
    const isBinding = readHtmlAttribute(attributes, "data-rx-text") !== undefined
      || readHtmlAttribute(attributes, "data-rx-text-host") !== undefined;
    if (id && targets.has(id)) {
      const entry = targets.get(id)!;
      const island = currentIsland ?? readHtmlAttribute(attributes, "data-rx-vue-island");
      if (isBinding) {
        conflicts.set(entry.target, { target: entry.target, owner: "text-binding" });
      } else if (island) {
        conflicts.set(entry.target, { target: entry.target, owner: "island", island });
      }
      if (!VOID_ELEMENTS.has(tag)) {
        openTargets.push({ id, depth: open.length });
      }
    } else if (isBinding && openTargets.length > 0) {
      // The target itself is plain markup, but the runtime patches a binding inside it: writing textContent over the
      // target would drop that node, and the patch that follows would put the server value back.
      for (const openTarget of openTargets) {
        const entry = targets.get(openTarget.id)!;
        if (!conflicts.has(entry.target)) {
          conflicts.set(entry.target, { target: entry.target, owner: "text-binding" });
        }
      }
    }
    if (VOID_ELEMENTS.has(tag)) {
      continue;
    }
    open.push({ tag, island: readHtmlAttribute(attributes, "data-rx-vue-island") });
    if (RAW_TEXT_ELEMENTS.has(tag)) {
      rawTextDepth = open.length - 1;
    }
  }
  return inDeclaredOrder();
}
