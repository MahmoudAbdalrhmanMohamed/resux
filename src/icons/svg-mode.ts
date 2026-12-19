import { h, type Ref, type VNode } from "vue";
import { resolveIconPaint } from "./paint.js";
import type { IconData } from "./types.js";

/** @internal */
export function renderSvgIcon(
  data: IconData,
  size: string,
  customClass?: string,
  attrs: Record<string, unknown> = {},
  nodeRef?: Ref<HTMLElement | null>
): VNode {
  const viewBox = data.viewBox || "0 0 24 24";
  const paint = resolveIconPaint(data);
  const classes = ["inline-block shrink-0 align-middle", customClass].filter(Boolean).join(" ");

  const childVNodes: VNode[] = [];

  if (data.body) {
    childVNodes.push(
      h("g", {
        innerHTML: data.body,
      })
    );
  } else if (data.paths?.length || data.path) {
    const paths = data.paths?.length
      ? data.paths
      : [{ d: data.path || "", opacity: data.opacity }];

    for (let i = 0; i < paths.length; i++) {
      const entry = paths[i];
      childVNodes.push(
        h("path", {
          key: i,
          d: entry.d,
          fill: entry.fill,
          stroke: entry.stroke,
          "stroke-width": entry.strokeWidth,
          "stroke-linecap": entry.strokeLinecap,
          "stroke-linejoin": entry.strokeLinejoin,
          "fill-rule": entry.fillRule || data.fillRule || "nonzero",
          "clip-rule": entry.clipRule || data.clipRule || "nonzero",
          opacity: entry.opacity,
        })
      );
    }
  }

  return h(
    "svg",
    {
      ref: nodeRef,
      xmlns: "http://www.w3.org/2000/svg",
      viewBox,
      width: size,
      height: size,
      fill: paint.fill,
      stroke: paint.stroke,
      "stroke-width": paint.strokeWidth,
      "stroke-linecap": paint.strokeLinecap,
      "stroke-linejoin": paint.strokeLinejoin,
      "fill-rule": data.fillRule,
      "clip-rule": data.clipRule,
      opacity: data.paths?.length ? data.opacity : undefined,
      class: classes,
      style: { width: size, height: size },
      "aria-hidden": "true",
      ...attrs,
    },
    childVNodes
  );
}
