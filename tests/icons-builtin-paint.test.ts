import { describe, expect, it } from "vitest";
import { iconDataToSvgString } from "../src/icons/css-mode.ts";
import { resolveIconPaint } from "../src/icons/paint.ts";
import { iconAliases, iconRegistry, STROKE_DESIGN_ICONS } from "../src/icons/registry.ts";
import { renderSvgIcon } from "../src/icons/svg-mode.ts";
import { transformStaticIcons } from "../src/icons/transform.ts";

// A ported Nuxt site rendered <Icon name="gg:mouse" /> as a filled pill where Nuxt draws an outlined mouse (18 Dec 2026).
// The cause was structural, not one bad row: every built-in row parsed as { name, path } with no fill and no stroke, so
// the renderers defaulted fill to currentColor and left stroke undefined, and every built-in icon painted solid. The
// registry already carried per-path fill and stroke for line-md:email-filled; the table simply never used them.
//
// Nothing before this asserted an icon's shape. The icon tests assert classes, sizes, sanitising, resolution and the
// data-icon-name attribute, which is why a filled mouse could ship through a green suite.
//
// The sweep is pinned at every renderer that draws a glyph, because they had drifted: the build-time static transform and
// the CSS mask carried fill and dropped stroke, so fixing only the registry would have turned the mouse from a filled
// pill into an invisible one.

const OUTLINE = {
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

describe("the paint every built-in icon carries", () => {
  it("gives each outline design fill none and a stroke, and every other row a fill", () => {
    const aliasNames = new Set(Object.keys(iconAliases).map((alias) => alias.toLowerCase()));
    const names = Object.keys(iconRegistry).filter((name) => !iconRegistry[name].paths && !aliasNames.has(name));
    expect(names.length, "the built-in table still parses its rows").toBeGreaterThanOrEqual(28);

    for (const name of names) {
      const data = iconRegistry[name];
      const outline = STROKE_DESIGN_ICONS[name];
      if (outline) {
        expect(data.fill, name).toBe(OUTLINE.fill);
        expect(data.stroke, name).toBe(OUTLINE.stroke);
        expect(data.strokeWidth, name).toBe(outline.strokeWidth);
        expect(data.strokeLinecap, name).toBe(OUTLINE.strokeLinecap);
        expect(data.strokeLinejoin, name).toBe(OUTLINE.strokeLinejoin);
      } else {
        expect(data.fill ?? "currentColor", name).toBe("currentColor");
        expect(data.stroke, name).toBeUndefined();
      }
    }
  });

  it("lists exactly the outline designs, so a row cannot change design silently", () => {
    expect(Object.keys(STROKE_DESIGN_ICONS).sort()).toEqual([
      "gg:mouse",
      "iconoir:flash",
      "lucide-lab:flower-lotus",
      "ph:check-circle-thin",
      "solar:command-linear",
      "solar:info-circle-outline",
      "svg-spinners:ring-resize",
    ]);
    for (const name of Object.keys(STROKE_DESIGN_ICONS)) {
      expect(iconRegistry[name], `${name} is a registry row`).toBeTruthy();
    }
  });

  it("gives every alias its target's paint", () => {
    for (const [alias, target] of Object.entries(iconAliases)) {
      expect(iconRegistry[alias.toLowerCase()], alias).toBe(iconRegistry[target.toLowerCase()]);
    }
  });

  it("keeps a multi-path row's own paint, which the registry has always carried", () => {
    const email = iconRegistry["line-md:email-filled"];
    expect(email.paths?.length).toBe(2);
    expect(email.paths?.[1].stroke).toBe("currentColor");
    expect(STROKE_DESIGN_ICONS["line-md:email-filled"]).toBeUndefined();
  });
});

describe("the glyph attributes each renderer emits", () => {
  it("inlines an outline icon as an outline in the build-time static transform", () => {
    const mouse = transformStaticIcons('<Icon name="gg:mouse" />');
    expect(mouse).toContain('fill="none"');
    expect(mouse).toContain('stroke="currentColor"');
    expect(mouse).toContain('stroke-width="2"');
    expect(mouse).toContain('stroke-linecap="round"');
    expect(mouse).toContain('stroke-linejoin="round"');
  });

  it("leaves a filled icon filled in the static transform", () => {
    const facebook = transformStaticIcons('<Icon name="mdi:facebook" />');
    expect(facebook).toContain('fill="currentColor"');
    expect(facebook).not.toContain("stroke");
  });

  it("leaves a tag that asks for a colour to the component, which can apply it", () => {
    // The inlined markup writes the glyph, the size, the class and the mode, and nothing else: inlining a tag with a
    // colour dropped the colour from the page entirely.
    const tag = '<Icon name="gg:mouse" color="#e11" />';
    expect(transformStaticIcons(tag)).toBe(tag);
    expect(transformStaticIcons('<Icon name="gg:mouse" title="Done" />')).toBe('<Icon name="gg:mouse" title="Done" />');
    expect(transformStaticIcons('<Icon name="gg:mouse" class="mine" />')).not.toBe('<Icon name="gg:mouse" class="mine" />');
  });

  it("does not let a caller's colour fill an outline", () => {
    const mouse = resolveIconPaint(iconRegistry["gg:mouse"], true);
    expect(mouse.fill).toBe("none");
    expect(mouse.stroke).toBe("currentColor");
    expect(mouse.strokeWidth).toBe("2");

    const facebook = resolveIconPaint(iconRegistry["mdi:facebook"], true);
    expect(facebook.fill).toBe("currentColor");
    expect(facebook.stroke).toBeUndefined();
  });

  it("carries the outline through the CSS mask svg", () => {
    const svg = iconDataToSvgString(iconRegistry["gg:mouse"]);
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-width="2"');
    expect(iconDataToSvgString(iconRegistry["mdi:facebook"])).not.toContain("stroke");
  });

  it("carries the outline through the Vue component", () => {
    const props = renderSvgIcon(iconRegistry["gg:mouse"], "1em").props as Record<string, unknown>;
    expect(props.fill).toBe("none");
    expect(props.stroke).toBe("currentColor");
    expect(props["stroke-width"]).toBe("2");
    expect(props["stroke-linecap"]).toBe("round");

    const filled = renderSvgIcon(iconRegistry["mdi:facebook"], "1em").props as Record<string, unknown>;
    expect(filled.fill).toBe("currentColor");
    expect(filled.stroke).toBeUndefined();
  });
});
