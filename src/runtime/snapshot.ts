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
/**
 * The id of the payload element the boot script parses (`RESUX_PAYLOAD_DATA_ID` in resume.ts), written here because the
 * program below is emitted as text and the reader works on the same document.
 */
const PAYLOAD_ELEMENT_ID = "__rx_payload";

export function getStaticSnapshotSource(): string {
  return [
    '(function(){var e=document.getElementById("' + SNAPSHOT_JSON_ID + '");if(!e)return;var d;try{d=JSON.parse(e.textContent)}catch(_){return}',
    'if(!d||!d.e||d.v!==' + SNAPSHOT_FORMAT + ")return;",
    // Seeds the state the runtime resumes with, and only a path that state already carries: this never invents state the
    // component did not declare. A primitive state is left alone rather than walked into. The payload element is the copy
    // the boot script parses, so writing it there is enough.
    "function seed(sc,p,v){var pl=document.getElementById(\"" + PAYLOAD_ELEMENT_ID + "\"),o,st,k,i;if(!pl||!pl.textContent)return;",
    "try{o=JSON.parse(pl.textContent)}catch(_){return}st=o&&o.scopes&&o.scopes[sc];if(!st||!st.state||typeof st.state!==\"object\")return;",
    "p=p.split(\".\");k=st.state;for(i=0;i<p.length-1;i++){k=k[p[i]];if(!k||typeof k!=\"object\")return}",
    "i=p[p.length-1];if(Array.isArray(k)||!Object.prototype.hasOwnProperty.call(k,i))return;var cur=k[i];if(cur&&typeof cur===\"object\")return;k[i]=v;try{pl.textContent=JSON.stringify(o)}catch(_){}}",
    "function r(){var c=Object.create(null);for(var i=0;i<d.e.length;i++){var s=d.e[i],v;if(!(s.k in c)){v=void 0;try{var w=localStorage.getItem(s.k);v=w===null?void 0:JSON.parse(w)}catch(_){}c[s.k]=v}v=c[s.k];",
    'var p=s.p.split("."),j;for(j=0;j<p.length;j++){if(v===null||typeof v!=="object"){v=void 0;break}v=v[p[j]]}',
    'if(v==null)continue;',
    'if(typeof v!=="string"&&typeof v!=="number"&&typeof v!=="boolean"){console.warn("[resux] snapshot "+s.t+": "+s.k+" does not hold a string, number or boolean, so the server value stays");continue}',
    // One entry with a selector this document cannot parse costs only itself: without this guard the throw would end
    // the loop and leave every later entry on its server value.
    'var t;try{t=document.querySelector(s.t)}catch(_){continue}if(!t)continue;',
    // The value is written into the node the runtime patches, not into the target: a target that wraps a marked node
    // would otherwise lose that node, and the runtime's re-query for the next patch would stop matching it. Both markers
    // name a patchable node, so one lookup covers a text binding and a raw-text host alike.
    'var h=t.querySelector("[data-rx-text],[data-rx-text-host]")||t,mk=h.getAttribute("data-rx-text")||h.getAttribute("data-rx-text-host"),str=String(v);',
    'if(mk)seed(mk.split(":")[0],s.p,v);h.textContent=str}}',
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

/**
 * The text-binding shapes the snapshot program cannot seed. A target that is, or contains, a single text binding whose
 * content is text alone is seeded, so it is not reported at all: the program writes the existing text node and the
 * state the page resumes with. These three are the shapes left over, and each is reported for its own reason.
 */
export type SnapshotTextBindingShape = "multiple-bindings" | "mixed-content";

export interface SnapshotTargetConflict {
  /** The selector the page declared. */
  target: string;
  owner: SnapshotTargetOwner;
  /** The island's name, when the owner is an island. */
  island?: string;
  /** Why the program cannot seed it, when the owner is a text binding. */
  shape?: SnapshotTextBindingShape;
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
/**
 * Every real tag in the document, in order. A "<" inside an attribute value, a comment, or the body of a script, style,
 * textarea or title is not a tag. A walker that guesses where a tag starts can be silenced by markup, and silence is the
 * one failure this check must not have.
 */
function scanTags(html: string): SnapshotTag[] {
  const tags: SnapshotTag[] = [];
  const lower = html.toLowerCase();
  let cursor = 0;
  while (cursor < html.length) {
    const next = html.indexOf("<", cursor);
    if (next < 0) {
      break;
    }
    if (html.startsWith("<!--", next)) {
      const close = html.indexOf("-->", next + 4);
      if (close < 0) {
        break;
      }
      cursor = close + 3;
      continue;
    }
    TAG_AT.lastIndex = next;
    const match = TAG_AT.exec(html);
    if (!match) {
      cursor = next + 1;
      continue;
    }
    const closing = match[1] === "/";
    const name = match[2].toLowerCase();
    const end = next + match[0].length;
    tags.push({ index: next, closing, name, attributes: closing ? "" : (match[3] ?? ""), end });
    cursor = end;
    if (!closing && RAW_TEXT_ELEMENTS.has(name) && !VOID_ELEMENTS.has(name)) {
      const close = lower.indexOf(`</${name}`, cursor);
      if (close < 0) {
        break;
      }
      cursor = close;
    }
  }
  return tags;
}

/** The opening tag whose own text covers this offset, so a tag-like string inside an attribute value is never a tag. */
function tagAtOffset(tags: SnapshotTag[], offset: number): SnapshotTag | undefined {
  for (const tag of tags) {
    if (tag.index > offset) {
      return undefined;
    }
    if (offset < tag.end) {
      return tag.closing ? undefined : tag;
    }
  }
  return undefined;
}



/** The open elements above this one, innermost first, as attribute strings. */
function ancestorAttributes(tags: SnapshotTag[], elementIndex: number): string[] {
  const ancestors: string[] = [];
  const skip = new Map<string, number>();
  for (let index = elementIndex - 1; index >= 0; index -= 1) {
    const tag = tags[index];
    if (tag.closing) {
      skip.set(tag.name, (skip.get(tag.name) ?? 0) + 1);
      continue;
    }
    const pending = skip.get(tag.name) ?? 0;
    if (pending > 0) {
      skip.set(tag.name, pending - 1);
      continue;
    }
    if (!VOID_ELEMENTS.has(tag.name)) {
      ancestors.push(tag.attributes);
    }
  }
  return ancestors;
}


function hasBindingAttribute(attributes: string): boolean {
  return readHtmlAttribute(attributes, "data-rx-text") !== undefined
    || readHtmlAttribute(attributes, "data-rx-text-host") !== undefined;
}

interface SnapshotTag {
  index: number;
  closing: boolean;
  name: string;
  attributes: string;
  end: number;
}

/** Every element in the target's own subtree that the runtime patches through a text binding, the target included. */
function bindingElementsIn(tags: SnapshotTag[], elementIndex: number): number[] {
  const element = tags[elementIndex];
  const found: number[] = [];
  if (hasBindingAttribute(element.attributes)) {
    found.push(elementIndex);
  }
  if (VOID_ELEMENTS.has(element.name)) {
    return found;
  }
  // A name stack rather than a counter: a nested element of another name must unwind on its own closing tag, or the walk
  // runs past the target and counts bindings that belong to the rest of the document.
  const open: string[] = [element.name];
  for (let index = elementIndex + 1; index < tags.length; index += 1) {
    const tag = tags[index];
    if (tag.closing) {
      if (open[open.length - 1] === tag.name) {
        open.pop();
        if (open.length === 0) {
          break;
        }
      }
      continue;
    }
    if (hasBindingAttribute(tag.attributes)) {
      found.push(index);
    }
    if (!VOID_ELEMENTS.has(tag.name)) {
      open.push(tag.name);
    }
  }
  return found;
}

/**
 * Reads the JSON the page boots from: the payload element the boot script parses. The document assembly knows the
 * payload before it is written into the body, so a caller that has it passes it in; otherwise the rendered HTML is
 * searched, which is all a caller holding only the app markup can do.
 */
function readPayloadJson(html: string, payloadJson?: string, tags?: SnapshotTag[]): unknown {
  if (payloadJson !== undefined) {
    if (!payloadJson) {
      return undefined;
    }
    try {
      return JSON.parse(payloadJson);
    } catch {
      return undefined;
    }
  }
  // The tag list is the only safe way to find the payload element: a planted id inside another script body must not be
  // taken for it, and a ">" inside an attribute value must not end its open tag.
  const scanned = tags ?? scanTags(html);
  // The framework emits the payload as a script element, and the document's own payload is the last one. Both halves
  // matter: a hand-written element carrying the same id must not be taken for it, and neither must an earlier one.
  let openIndex = -1;
  for (let index = 0; index < scanned.length; index += 1) {
    const tag = scanned[index];
    if (!tag.closing && tag.name === "script" && readHtmlAttribute(tag.attributes, "id") === PAYLOAD_ELEMENT_ID) {
      openIndex = index;
    }
  }
  if (openIndex < 0) {
    return undefined;
  }
  const open = scanned[openIndex];
  const close = scanned.slice(openIndex + 1).find((tag) => tag.closing && tag.name === open.name);
  if (!close) {
    return undefined;
  }
  try {
    return JSON.parse(html.slice(open.end, close.index));
  } catch {
    return undefined;
  }
}

/**
 * Whether the state the page resumes with already carries the declared path in the scope its target belongs to. This is
 * the difference between a snapshot that keeps updating and one that jumps back: the program seeds only a path that is
 * already there, so a declaration naming a path the state does not have writes the value and then loses it at resume.
 * `unknown` when the document carries no payload or the target carries no marker, which is not evidence of a problem.
 */
export function snapshotPathInResumedState(
  html: string,
  entry: SnapshotEntry,
  tags: SnapshotTag[],
  elementIndex: number,
  payloadJson?: string,
): "present" | "absent" | "unknown" {
  const element = tags[elementIndex];
  const marker = hasBindingAttribute(element.attributes)
    ? readHtmlAttribute(element.attributes, "data-rx-text") ?? readHtmlAttribute(element.attributes, "data-rx-text-host")
    : bindingElementsIn(tags, elementIndex)
      .map((index) => readHtmlAttribute(tags[index].attributes, "data-rx-text")
        ?? readHtmlAttribute(tags[index].attributes, "data-rx-text-host"))
      .find((value) => value !== undefined);
  if (!marker) {
    return "unknown";
  }
  const payload = readPayloadJson(html, payloadJson, tags) as { scopes?: Record<string, { state?: unknown }> } | undefined;
  const state = payload?.scopes?.[marker.split(":")[0]]?.state;
  if (!state || typeof state !== "object") {
    return "unknown";
  }
  // An empty state is not evidence that the path is wrong: it is a page whose values are hydrated elsewhere, which is
  // the ordinary case on a rendered page, and the store's own cart is exactly that.
  if (Object.keys(state as Record<string, unknown>).length === 0) {
    return "unknown";
  }
  let cursor: unknown = state;
  const parts = entry.path.split(".");
  for (const part of parts.slice(0, -1)) {
    if (cursor === null || typeof cursor !== "object") {
      return "absent";
    }
    cursor = (cursor as Record<string, unknown>)[part];
  }
  const last = parts[parts.length - 1];
  if (cursor === null || typeof cursor !== "object" || !Object.prototype.hasOwnProperty.call(cursor, last)) {
    return "absent";
  }
  return "present";
}

/**
 * Whether the program can seed this target. It seeds one binding node, so a target with a single binding whose content
 * is text alone is seeded and needs no report; anything else is reported with the shape that stops it.
 */
function textBindingShape(tags: SnapshotTag[], elementIndex: number): SnapshotTextBindingShape | "seedable" | undefined {
  const bindings = bindingElementsIn(tags, elementIndex);
  if (bindings.length === 0) {
    return undefined;
  }
  if (bindings.length > 1) {
    return "multiple-bindings";
  }
  const [binding] = bindings;
  if (VOID_ELEMENTS.has(tags[binding].name)) {
    return "mixed-content";
  }
  // A comment holds no element, so a write does not lose anything a patch would need; the scan drops comments.
  const next = tags[binding + 1];
  if (!next || next.closing) {
    return "seedable";
  }
  return "mixed-content";
}

/**
 * Finds the declared targets the runtime also owns and the program cannot seed: one inside a server-rendered island
 * container, and a text-binding target whose shape stops the seed (see `SnapshotTextBindingShape`). A target with a
 * single text binding whose content is text alone is seeded by the program and is not reported.
 *
 * The work is per target, not per document: locate each declared target, then inspect that element and its ancestors.
 * A target the selector cannot resolve is reported as unchecked rather than passed over in silence.
 */
export function findSnapshotTargetConflicts(
  html: string,
  entries: SnapshotEntry[],
  payloadJson?: string,
): SnapshotTargetConflict[] {
  if (!html || entries.length === 0) {
    return [];
  }
  const tags = scanTags(html);
  const conflicts = new Map<string, SnapshotTargetConflict>();
  for (const entry of entries) {
    const id = resolveSnapshotTargetId(entry.target);
    if (!id) {
      conflicts.set(entry.target, { target: entry.target, owner: "unchecked" });
      continue;
    }
    for (const offset of idOffsets(html, id)) {
      const element = tagAtOffset(tags, offset);
      if (!element || readHtmlAttribute(element.attributes, "id") !== id) {
        continue;
      }
      const elementIndex = tags.indexOf(element);
      const shape = textBindingShape(tags, elementIndex);
      if (shape && shape !== "seedable") {
        conflicts.set(entry.target, { target: entry.target, owner: "text-binding", shape });
        break;
      }
      const island = readHtmlAttribute(element.attributes, "data-rx-vue-island")
        ?? ancestorAttributes(tags, elementIndex)
          .map((attributes) => readHtmlAttribute(attributes, "data-rx-vue-island"))
          .find((value) => value !== undefined);
      if (island !== undefined) {
        conflicts.set(entry.target, { target: entry.target, owner: "island", island });
        break;
      }
      if (shape === "seedable"
        && snapshotPathInResumedState(html, entry, tags, elementIndex, payloadJson) === "absent") {
        conflicts.set(entry.target, { target: entry.target, owner: "text-binding" });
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

/** Where each `id="<id>"` starts in the document. */
function idOffsets(html: string, id: string): number[] {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`\\sid\\s*=\\s*(?:"${escaped}"|'${escaped}')`, "gi");
  const found: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    found.push(match.index);
  }
  return found;
}
