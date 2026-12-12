import { DEFAULT_ICON_SIZE, normalizeIconSize } from "./constants.js";
import { buildCssMaskStyle } from "./css-mode.js";
import { resolveIconSync } from "./resolver.js";
import type { IconData, ResuxIconsConfig } from "./types.js";

function readAttr(tag: string, name: string): string | null {
  const match = new RegExp(String.raw`(?:^|\s)${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match?.[1] ?? match?.[2] ?? null;
}

function hasBooleanAttr(tag: string, name: string, value: string): boolean {
  return new RegExp(String.raw`(?:^|\s):?${name}\s*=\s*(?:"${value}"|'${value}')`, "i").test(tag);
}

function iconDataToSvgMarkup(data: IconData, size: string, customClass: string): string {
  const viewBox = data.viewBox || "0 0 24 24";
  const fill = data.fill || "currentColor";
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
        if (p.opacity) attrs += ` opacity="${p.opacity}"`;
        return `<path ${attrs}/>`;
      })
      .join("");
  } else if (data.path) {
    const opacityAttr = data.opacity ? ` opacity="${data.opacity}"` : "";
    content = `<path d="${data.path}"${opacityAttr}/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${size}" height="${size}" fill="${fill}" class="${classes}" style="width: ${size}; height: ${size};" aria-hidden="true">${content}</svg>`;
}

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
