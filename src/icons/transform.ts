import { DEFAULT_ICON_SIZE, normalizeIconSize } from "./constants.js";
import { buildCssMaskStyle } from "./css-mode.js";
import { paintAttributes, resolveIconPaint } from "./paint.js";
import { resolveIconSync } from "./resolver.js";
import type { IconData, ResuxIconsConfig } from "./types.js";

function readAttr(tag: string, name: string): string | null {
  const match = new RegExp(String.raw`(?:^|\s)${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match?.[1] ?? match?.[2] ?? null;
}

function hasBooleanAttr(tag: string, name: string, value: string): boolean {
  return new RegExp(String.raw`(?:^|\s):?${name}\s*=\s*(?:"${value}"|'${value}')`, "i").test(tag);
}

// Props the inlined markup cannot reproduce. The static path writes the glyph, the size, the class and the mode, and
// nothing else, so a tag that asks for anything more has to stay a component: inlining it drops what the caller asked
// for, silently. <Icon name="gg:mouse" color="#e11" /> used to inline and render in the inherited colour with the colour
// gone from the markup entirely, which is the same server-and-client disagreement as the fill bug in the row table.
const RUNTIME_ONLY_PROPS = ["color", "title", "unstyled", "style", "loading", "lazy"];

function asksForRuntimeOnlyProp(attrs: string): boolean {
  return RUNTIME_ONLY_PROPS.some((prop) =>
    new RegExp(String.raw`(?:^|\s):?${prop}(?:\s*=|\s|/>|$)`, "i").test(attrs)
  );
}

function iconDataToSvgMarkup(data: IconData, size: string, customClass: string): string {
  const viewBox = data.viewBox || "0 0 24 24";
  const paint = paintAttributes(resolveIconPaint(data));
  const classes = ["inline-block shrink-0 align-middle", customClass].filter(Boolean).join(" ");

  let content = "";
  if (data.body) {
    content = data.body;
  } else if (data.paths?.length) {
    content = data.paths
      .map((p) => {
        let attrs = `d="${p.d}"`;
        if (p.fill) attrs += ` fill="${p.fill}"`;
        if (p.stroke) attrs += ` stroke="${p.stroke}"`;
        if (p.strokeWidth) attrs += ` stroke-width="${p.strokeWidth}"`;
        if (p.strokeLinecap) attrs += ` stroke-linecap="${p.strokeLinecap}"`;
        if (p.strokeLinejoin) attrs += ` stroke-linejoin="${p.strokeLinejoin}"`;
        if (p.opacity) attrs += ` opacity="${p.opacity}"`;
        return `<path ${attrs}/>`;
      })
      .join("");
  } else if (data.path) {
    const opacityAttr = data.opacity ? ` opacity="${data.opacity}"` : "";
    content = `<path d="${data.path}"${opacityAttr}/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${size}" height="${size}" ${paint.join(" ")} class="${classes}" style="width: ${size}; height: ${size};" aria-hidden="true">${content}</svg>`;
}

/** @internal */
export function transformStaticIcons(templateCode: string, config?: ResuxIconsConfig): string {
  if (!templateCode || typeof templateCode !== "string") return templateCode;

  const iconTagPattern = /<(Icon|ResuxIcon)\b([^>]*?)(?:\/>|>[\s\S]*?<\/\1\s*>)/gi;

  return templateCode.replaceAll(iconTagPattern, (fullMatch, _tag, attrs) => {
    // If attrs contains directives or dynamic bindings, preserve component for runtime
    if (/(?:^|\s)(?:v-|@|:)[a-z0-9_-]+/i.test(attrs)) {
      return fullMatch;
    }

    // If name is dynamic (:name="..."), skip compile-time inlining
    if (/\s:name\s*=/i.test(attrs)) {
      return fullMatch;
    }

    // A prop the inlined markup cannot carry means the tag stays a component.
    if (asksForRuntimeOnlyProp(attrs)) {
      return fullMatch;
    }

    const name = readAttr(attrs, "name");
    if (!name) return fullMatch;

    const size = normalizeIconSize(readAttr(attrs, "size") || config?.defaultSize);
    const mode = readAttr(attrs, "mode") || config?.mode || "svg";
    const customClass = readAttr(attrs, "class") || "";
    const isSsrDisabled = hasBooleanAttr(attrs, "ssr", "false") || config?.ssr === false;

    // Client-only icons must stay as components so they render after hydration
    if (isSsrDisabled) {
      return fullMatch;
    }

    // Try resolving statically at build time
    const data = resolveIconSync(name, config);
    if (!data) {
      // Leave intact for runtime component resolution
      return fullMatch;
    }

    if (mode === "css") {
      const style = buildCssMaskStyle(data, size);
      const styleString = Object.entries(style)
        .map(([k, v]) => `${k.replaceAll(/([A-Z])/g, "-$1").toLowerCase()}: ${v}`)
        .join("; ");
      const escapedStyle = styleString.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
      const cssClasses = ["resux-icon resux-icon--css inline-block shrink-0 align-middle", customClass]
        .filter(Boolean)
        .join(" ");
      return `<span class="${cssClasses}" style="${escapedStyle};" aria-hidden="true"></span>`;
    }

    return iconDataToSvgMarkup(data, size, customClass);
  });
}

export function createIconsVitePlugin(config?: ResuxIconsConfig) {
  return {
    name: "resux:icons-static-transform",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      if (id.endsWith(".vue") || id.includes("vue&type=template") || id.endsWith(".mjs") || id.endsWith(".js") || id.endsWith(".ts")) {
        return {
          code: transformStaticIcons(code, config),
          map: null,
        };
      }
      return null;
    },
  };
}
