import type { IconData } from "./types.js";

/**
 * The presentation attributes an icon's glyph needs, resolved in one place.
 *
 * A single-path icon carries its paint on the icon itself and its paths inherit it; a multi-path icon may
 * override per path. Four renderers draw that same icon - the Vue component (svg-mode), the server string
 * renderer (runtime), the build-time static transform (transform) and the CSS mask (css-mode) - and each
 * resolved the attributes separately. The transform and the CSS mask carried fill and dropped stroke, so a
 * stroke design painted solid or lost its weight: gg:mouse came out as a filled pill on a ported Nuxt site
 * (18 Dec 2026) where Nuxt draws an outlined mouse. Resolving it once is what stops them drifting again.
 */
export interface IconPaint {
  fill: string;
  stroke?: string;
  strokeWidth?: string;
  strokeLinecap?: string;
  strokeLinejoin?: string;
}

/**
 * Whether the icon is drawn as a stroked line rather than a filled shape. `fill="none"` is not a colour an icon can be
 * recoloured out of: it is the absence of a fill, and a colour reaches an outline through the stroke.
 */
export function isOutlineDesign(data: IconData): boolean {
  return data.fill === "none" && Boolean(data.stroke);
}

export function resolveIconPaint(data: IconData, colorOverride = false): IconPaint {
  const outline = isOutlineDesign(data);
  return {
    // A caller's colour replaces the icon's own paint with currentColor, which inherits it from the element. It must not
    // turn "no fill" into a fill: <Icon name="gg:mouse" color="#e11" /> rendered a solid pill again because the server
    // read the colour as a reason to fill, while the client kept fill none - the same props drawing two different icons.
    fill: outline ? "none" : colorOverride ? "currentColor" : data.fill || "currentColor",
    stroke: data.stroke,
    strokeWidth: data.strokeWidth,
    strokeLinecap: data.strokeLinecap,
    strokeLinejoin: data.strokeLinejoin,
  };
}

/** The paint as svg attributes, in the order the renderers have always emitted them. */
export function paintAttributes(
  paint: IconPaint,
  escape: (value: string) => string = (value) => value
): string[] {
  const attrs = [`fill="${escape(paint.fill)}"`];
  if (paint.stroke) attrs.push(`stroke="${escape(paint.stroke)}"`);
  if (paint.strokeWidth) attrs.push(`stroke-width="${escape(paint.strokeWidth)}"`);
  if (paint.strokeLinecap) attrs.push(`stroke-linecap="${escape(paint.strokeLinecap)}"`);
  if (paint.strokeLinejoin) attrs.push(`stroke-linejoin="${escape(paint.strokeLinejoin)}"`);
  return attrs;
}

/**
 * A css mask url around an encoded svg.
 *
 * The encoder leaves the svg's own attribute quotes as single quotes and keeps spaces raw, so the url has to be
 * double-quoted: with `url('...')` the first attribute quote ends the url, the declaration is dropped, and the element
 * paints as a solid square of background-color with no mask at all. The server renderer did exactly that for every icon
 * in css mode until this helper existed; css-mode.ts had always used double quotes, which is why the two disagreed.
 */
export function maskUrlForDataUri(dataUri: string): string {
  return `url("${dataUri}")`;
}
