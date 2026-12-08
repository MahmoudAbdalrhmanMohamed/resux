import type { IconData, IconPathData } from "./types.js";

export function readSvgAttribute(source: string, name: string): string {
  const escapedName = name.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  const pattern = String.raw`(?:^|\s)${escapedName}\s*=\s*(?:"([^"]*)"|'([^']*)')`;
  const match = new RegExp(pattern, "i").exec(source);
  return (match?.[1] ?? match?.[2] ?? "").trim();
}

export function readSvgPresentationAttributes(source: string): Partial<IconData> {
  const output: Partial<IconData> = {};
  const attributes = [
    ["opacity", "opacity"],
    ["fill", "fill"],
    ["stroke", "stroke"],
    ["stroke-width", "strokeWidth"],
    ["stroke-linecap", "strokeLinecap"],
    ["stroke-linejoin", "strokeLinejoin"],
    ["fill-rule", "fillRule"],
    ["clip-rule", "clipRule"],
  ] as const;
  for (const [attributeName, propertyName] of attributes) {
    const value = readSvgAttribute(source, attributeName);
    if (value) output[propertyName] = value;
  }
  return output;
}

function inheritedSvgPresentation(source: string): Partial<IconData> {
  const { opacity: _opacity, ...inherited } = readSvgPresentationAttributes(source);
  return inherited;
}

function updateInheritedStackForGroup(
  source: string,
  closing: boolean,
  inheritedStack: Array<Partial<IconData>>
): void {
  if (closing) {
    if (inheritedStack.length > 1) inheritedStack.pop();
    return;
  }
  inheritedStack.push({
    ...inheritedStack.at(-1),
    ...inheritedSvgPresentation(source),
  });
  if (/\/\s*>$/.test(source) && inheritedStack.length > 1) {
    inheritedStack.pop();
  }
}

function parsePathElement(
  source: string,
  inherited: Partial<IconData> | undefined
): IconPathData | null {
  const d = readSvgAttribute(source, "d").slice(0, 65_536);
  if (!d) return null;
  return {
    d,
    ...inherited,
    ...readSvgPresentationAttributes(source),
  };
}

/**
 * Elements an inlined icon body may contain. Anything not named here is dropped with its content, so an unknown
 * element fails closed instead of reaching the page.
 */
const ALLOWED_SVG_ELEMENTS = new Set([
  "svg", "g", "path", "circle", "rect", "ellipse", "line", "polyline", "polygon",
  "defs", "use", "clippath", "mask", "lineargradient", "radialgradient", "stop", "title",
  "symbol", "text", "tspan"
]);

/**
 * Attributes an inlined icon body may carry. Presentation attributes and geometry only: no event handlers, no
 * style (a style value can carry a url()), and href is handled separately because it can point off-document.
 */
const ALLOWED_SVG_ATTRIBUTES = new Set([
  "d", "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "stroke-miterlimit", "opacity", "transform",
  "x", "y", "width", "height", "cx", "cy", "r", "rx", "ry", "x1", "y1", "x2", "y2", "points",
  "viewbox", "preserveaspectratio", "id", "class", "clip-path", "clip-rule", "mask", "offset",
  "stop-color", "stop-opacity", "gradientunits", "gradienttransform", "aria-hidden", "role", "focusable",
  // text and tspan: presentation attributes only, so a letter-shaped glyph renders. Text cannot execute anything.
  "dx", "dy", "font-family", "font-size", "font-weight", "text-anchor", "dominant-baseline"
]);

/** SVG element names are case sensitive: keep the canonical spelling for the ones that are not all lowercase. */
const CANONICAL_SVG_ELEMENTS: Record<string, string> = {
  clippath: "clipPath",
  lineargradient: "linearGradient",
  radialgradient: "radialGradient"
};

/** Same for the camelCase presentation attributes. */
const CANONICAL_SVG_ATTRIBUTES: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  "clip-path": "clip-path",
  "clip-rule": "clip-rule",
  "stop-color": "stop-color",
  "stop-opacity": "stop-opacity",
  "fill-rule": "fill-rule",
  "fill-opacity": "fill-opacity",
  "stroke-width": "stroke-width",
  "stroke-linecap": "stroke-linecap",
  "stroke-linejoin": "stroke-linejoin",
  "stroke-dasharray": "stroke-dasharray",
  "stroke-dashoffset": "stroke-dashoffset",
  "stroke-opacity": "stroke-opacity",
  "stroke-miterlimit": "stroke-miterlimit",
  "aria-hidden": "aria-hidden",
  focusable: "focusable"
};

const SVG_TAG = /<\s*(\/?)\s*([A-Za-z][A-Za-z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>/g;
const SVG_ATTRIBUTE = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

function escapeSvgText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeSvgAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Keeps only allowlisted attributes, and only a href that points inside this document. */
function sanitizeSvgAttributes(raw: string): string {
  let out = "";
  for (const match of raw.matchAll(SVG_ATTRIBUTE)) {
    const name = match[1].toLowerCase();
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (name === "href" || name === "xlink:href") {
      // A glyph may reference its own <defs>; anything off-document or scripted is dropped.
      if (!value.trim().startsWith("#")) continue;
      out += ` ${match[1]}="${escapeSvgAttribute(value.trim())}"`;
      continue;
    }
    if (!ALLOWED_SVG_ATTRIBUTES.has(name)) continue;
    const attributeName = CANONICAL_SVG_ATTRIBUTES[name] ?? match[1];
    out += ` ${attributeName}="${escapeSvgAttribute(value)}"`;
  }
  return out;
}

/**
 * Keeps the parts of an svg body that are safe to inline into a page, and drops everything else with its content.
 * This is an allowlist: an element or attribute nobody named here is removed rather than passed through, so a glyph
 * that carries script, an event handler, an off-document reference or an unknown element cannot reach the output.
 */
export function sanitizeSvgBody(body: string): string {
  if (!body) return "";
  const out: string[] = [];
  let lastIndex = 0;
  let skipped: { name: string; depth: number } | null = null;
  SVG_TAG.lastIndex = 0;
  for (let match = SVG_TAG.exec(body); match; match = SVG_TAG.exec(body)) {
    const text = body.slice(lastIndex, match.index);
    if (!skipped && text.trim()) out.push(escapeSvgText(text));
    lastIndex = SVG_TAG.lastIndex;
    const closing = match[1] === "/";
    const lowerName = match[2].toLowerCase();
    const name = lowerName;
    const selfClosing = match[4] === "/";
    if (skipped) {
      if (closing && name === skipped.name) {
        skipped.depth -= 1;
        if (skipped.depth === 0) skipped = null;
      } else if (!closing && name === skipped.name && !selfClosing) {
        skipped.depth += 1;
      }
      continue;
    }
    if (!ALLOWED_SVG_ELEMENTS.has(name)) {
      if (!closing && !selfClosing) skipped = { name, depth: 1 };
      continue;
    }
    const tagName = CANONICAL_SVG_ELEMENTS[lowerName] ?? lowerName;
    if (closing) {
      out.push(`</${tagName}>`);
      continue;
    }
    out.push(`<${tagName}${sanitizeSvgAttributes(match[3] ?? "")}${selfClosing ? "/" : ""}>`);
  }
  const tail = body.slice(lastIndex);
  if (!skipped && tail.trim()) out.push(escapeSvgText(tail));
  return out.join("");
}

export function parseSvgText(svgText: string): IconData | null {
  if (!svgText || typeof svgText !== "string") return null;

  const svgRoot = /<svg\b[^>]*>/i.exec(svgText)?.[0];
  if (!svgRoot) return null;

  const rootPresentation = readSvgPresentationAttributes(svgRoot);
  const inheritedStack: Array<Partial<IconData>> = [inheritedSvgPresentation(svgRoot)];
  const paths: IconPathData[] = [];

  for (const match of svgText.matchAll(/<\/?(?:svg|g|path)\b[^>]*>/gi)) {
    const source = match[0];
    const closing = source.startsWith("</");
    const tag = /^<\/?([A-Za-z]+)/.exec(source)?.[1]?.toLowerCase();
    if (!tag || tag === "svg") continue;

    if (tag === "g") {
      updateInheritedStackForGroup(source, closing, inheritedStack);
      continue;
    }

    if (closing || paths.length >= 128) continue;
    const pathEntry = parsePathElement(source, inheritedStack.at(-1));
    if (pathEntry) paths.push(pathEntry);
  }

  const innerMatch = /<svg\b[^>]*>([\s\S]*?)<\/svg>/i.exec(svgText);
  const innerBody = innerMatch ? sanitizeSvgBody(innerMatch[1].trim()) : "";

  if (!paths.length) {
    if (!innerBody) return null;
    return {
      body: innerBody,
      viewBox: readSvgAttribute(svgRoot, "viewBox") || "0 0 24 24",
      ...rootPresentation,
    };
  }

  return {
    path: paths[0].d,
    paths,
    body: innerBody || undefined,
    viewBox: readSvgAttribute(svgRoot, "viewBox") || "0 0 24 24",
    ...rootPresentation,
  };
}
