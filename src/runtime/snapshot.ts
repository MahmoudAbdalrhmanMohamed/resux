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
    if (!segments.every((segment) => IDENTIFIER_SEGMENT.test(segment))) {
      continue;
    }
    if (typeof target !== "string" || !target.trim() || target.length > 200) {
      continue;
    }
    entries.push({ key, path, target });
  }
  return entries;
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
    "function r(){for(var i=0;i<d.e.length;i++){var s=d.e[i],v;try{v=localStorage.getItem(s.k);if(v===null)continue;v=JSON.parse(v)}catch(_){continue}",
    'var p=s.p.split("."),j;for(j=0;j<p.length;j++){if(v===null||typeof v!=="object"){v=void 0;break}v=v[p[j]]}',
    'if(typeof v!=="string"&&typeof v!=="number"&&typeof v!=="boolean")continue;var t=document.querySelector(s.t);if(t)t.textContent=String(v)}}',
    'r();addEventListener("pageshow",function(ev){if(ev.persisted)r()})})();',
  ].join("");
}

/** The script source a page emits, or "" when it declares nothing. */
export function renderSnapshotBlock(entries: SnapshotEntry[]): string {
  if (entries.length === 0) {
    return "";
  }
  const payload = escapeJsonForScript(JSON.stringify({
    v: SNAPSHOT_FORMAT,
    e: entries.map((entry) => ({ k: entry.key, p: entry.path, t: entry.target })),
  }));
  return `<script type="application/json" id="${SNAPSHOT_JSON_ID}">${payload}</script>`
    + `<script>${getStaticSnapshotSource()}</script>`;
}

/** The `script-src` hash source for the snapshot program. An app that declares no snapshot entry never emits it. */
export function getSnapshotCspHash(): string {
  const digest = createHash("sha256").update(getStaticSnapshotSource(), "utf8").digest("base64");
  return `'sha256-${digest}'`;
}
