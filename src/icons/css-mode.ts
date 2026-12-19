import { h, type VNode } from "vue";
import { maskUrlForDataUri, paintAttributes, resolveIconPaint } from "./paint.js";
import type { IconData } from "./types.js";

/** @internal */
export function iconDataToSvgString(data: IconData): string {
  const viewBox = data.viewBox || "0 0 24 24";

  if (data.body) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${data.body}</svg>`;
  }

  const paths = data.paths?.length ? data.paths : [{ d: data.path || "", opacity: data.opacity }];

  const pathElements = paths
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

  const paint = paintAttributes(resolveIconPaint(data)).join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" ${paint}>${pathElements}</svg>`;
}

/** @internal */
export function svgToDataUri(svg: string): string {
  // Clean, minimal escaping for inline svg in CSS url()
  const cleanSvg = svg.trim().replaceAll(/\s+/g, " ");
  const encoded = encodeURIComponent(cleanSvg)
    .replaceAll("%20", " ")
    .replaceAll("%3D", "=")
    .replaceAll("%3A", ":")
    .replaceAll("%2F", "/")
    .replaceAll("%22", "'");

  return `data:image/svg+xml;utf8,${encoded}`;
}

/** @internal */
export function buildCssMaskStyle(data: IconData, size: string): Record<string, string> {
  const svg = iconDataToSvgString(data);
  const maskValue = `${maskUrlForDataUri(svgToDataUri(svg))} no-repeat 50% 50%`;

  return {
    width: size,
    height: size,
    display: "inline-block",
    backgroundColor: "currentColor",
    mask: maskValue,
    WebkitMask: maskValue,
    maskSize: "100% 100%",
    WebkitMaskSize: "100% 100%",
  };
}

/** @internal */
export function renderCssMaskIcon(
  data: IconData,
  size: string,
  customClass?: string,
  attrs: Record<string, unknown> = {}
): VNode {
  const style = buildCssMaskStyle(data, size);
  const classes = ["resux-icon resux-icon--css inline-block shrink-0 align-middle", customClass]
    .filter(Boolean)
    .join(" ");

  return h("span", {
    class: classes,
    style,
    "aria-hidden": "true",
    ...attrs,
  });
}
