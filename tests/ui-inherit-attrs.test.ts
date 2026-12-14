// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h } from "vue";
import {
  RxAccordion, RxAlert, RxAutoAnimate, RxAvatar, RxBadge, RxButton, RxCard, RxDivider, RxDropdown,
  RxIcon, RxKbd, RxModal, RxMotion, RxPopover, RxReveal, RxSkeleton, RxTabs, RxTooltip
} from "../src/ui/index.js";

const spreading = {
  RxAccordion, RxAlert, RxAutoAnimate, RxAvatar, RxBadge, RxButton, RxCard, RxDivider, RxDropdown,
  RxIcon, RxKbd, RxModal, RxMotion, RxPopover, RxReveal, RxSkeleton, RxTabs, RxTooltip
};

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
});

function renderRoot(component: unknown, props: Record<string, unknown> = {}): Element {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(defineComponent({
    setup() {
      return () => h(component as never, { class: "probe-class", ...props });
    }
  }));
  app.mount(container);
  mounted.push(() => app.unmount());
  return container.firstElementChild as Element;
}

describe("a component that spreads attrs itself does not also inherit them", () => {
  it("sets inheritAttrs: false on every component that spreads attrs", () => {
    const missing = Object.entries(spreading)
      .filter(([, component]) => (component as { inheritAttrs?: boolean }).inheritAttrs !== false)
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  it.each([
    ["RxButton", RxButton, {}],
    ["RxCard", RxCard, {}],
    ["RxBadge", RxBadge, {}],
    ["RxSkeleton", RxSkeleton, {}],
    ["RxDivider", RxDivider, {}],
    ["RxKbd", RxKbd, {}],
    ["RxAvatar", RxAvatar, { name: "Ada" }]
  ])("renders the consumer's class once on %s", (_name, component, props) => {
    const root = renderRoot(component, props as Record<string, unknown>);
    const classes = (root.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    expect(classes.filter((value) => value === "probe-class")).toHaveLength(1);
  });
});
