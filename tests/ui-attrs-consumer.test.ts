// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h } from "vue";
import * as ui from "../src/ui/index.js";

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
});

function mount(component: unknown, props: Record<string, unknown>): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(defineComponent({ setup: () => () => h(component as never, props) }));
  app.mount(container);
  mounted.push(() => app.unmount());
  return container;
}

// Counting elements that match a selector is not enough: one element carrying
// the token twice still matches once, and so does classList.contains. Count the
// token inside every class attribute instead.
function classTokenCount(root: HTMLElement, token: string): number {
  let count = 0;
  for (const element of Array.from(root.querySelectorAll("*"))) {
    const value = element.getAttribute("class");
    if (!value) continue;
    for (const part of value.split(/\s+/)) {
      if (part === token) count += 1;
    }
  }
  return count;
}

type Case = { name: string; props?: Record<string, unknown> };

// Every component the UI entry exports. A consumer puts attributes on the tag;
// each one has to arrive on an element the consumer can see.
const cases: Case[] = [
  { name: "RxMotion" },
  { name: "RxReveal" },
  { name: "RxAutoAnimate" },
  { name: "RxButton" },
  { name: "RxCard" },
  { name: "RxBadge" },
  { name: "RxInput" },
  { name: "RxSelect", props: { options: [{ label: "One", value: "one" }] } },
  { name: "RxDatePicker" },
  { name: "RxPopover", props: { open: true } },
  { name: "RxIcon", props: { name: "check" } },
  { name: "RxAvatar" },
  { name: "RxAlert" },
  { name: "RxAccordion" },
  { name: "RxTooltip", props: { text: "Hint" } },
  { name: "RxDropdown", props: { open: true, items: [{ label: "One" }] } },
  { name: "RxTabs" },
  { name: "RxTextarea" },
  { name: "RxSwitch" },
  { name: "RxSkeleton" },
  { name: "RxDivider" },
  { name: "RxKbd" },
  { name: "RxModal", props: { open: true } },
];

describe("every component hands a consumer's attributes to the DOM", () => {
  for (const c of cases) {
    it(`${c.name} renders the consumer's id, aria-label, data attribute, listener and class`, () => {
      const component = (ui as Record<string, unknown>)[c.name];
      expect(component, `${c.name} is exported`).toBeTruthy();

      let clicks = 0;
      const container = mount(component, {
        ...(c.props ?? {}),
        id: "consumer-id",
        "aria-label": "consumer label",
        "data-probe": "yes",
        class: "probe-class",
        onClick: () => {
          clicks += 1;
        },
      });

      const probe = container.querySelector('[data-probe="yes"]');
      expect(probe, `${c.name} renders data-probe`).not.toBeNull();
      expect(probe?.id, `${c.name} renders the consumer's id on the same element`).toBe("consumer-id");
      expect(probe?.getAttribute("aria-label"), `${c.name} renders the consumer's aria-label`).toBe("consumer label");

      expect(classTokenCount(container, "probe-class"), `${c.name} renders the consumer's class exactly once, counted in the class attribute`).toBe(1);

      (probe as HTMLElement).click();
      expect(clicks, `${c.name} runs the consumer's click listener exactly once`).toBe(1);
    });
  }
});

// A class attribute that is present but empty is not the same DOM as no class attribute at all, and the order of the
// merge decides which tokens a consumer's element carries. Pin the exact attribute string, not the presence of a token.
describe("the class attribute a consumer's tag produces", () => {
  const cases: Array<{ name: string; props: Record<string, unknown>; own: string }> = [
    { name: "RxPopover", props: { open: true }, own: "rx-popover" },
    { name: "RxTooltip", props: { text: "Hint" }, own: "rx-tooltip-wrapper" },
    { name: "RxDropdown", props: { open: true, items: [{ label: "One" }] }, own: "rx-dropdown" },
  ];

  for (const c of cases) {
    const component = (ui as Record<string, unknown>)[c.name];

    it(`${c.name} writes no class attribute at all in unstyled mode with no consumer class`, () => {
      const container = mount(component, { ...c.props, unstyled: true });
      const root = container.firstElementChild as HTMLElement;
      expect(root.hasAttribute("class"), `${c.name} renders no class attribute`).toBe(false);
    });

    it(`${c.name} keeps only the consumer's class in unstyled mode`, () => {
      const container = mount(component, { ...c.props, unstyled: true, class: "probe-class" });
      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute("class"), `${c.name} leaves the consumer's class alone`).toBe("probe-class");
    });

    it(`${c.name} merges the consumer's class with its own, once each, in styled mode`, () => {
      const container = mount(component, { ...c.props, class: "probe-class" });
      const root = container.firstElementChild as HTMLElement;
      expect(root.getAttribute("class"), `${c.name} carries both classes once`).toBe(`probe-class ${c.own}`);
    });
  }
});

describe("the components that used to drop attributes on an inner node", () => {
  it("RxPopover still merges the consumer's class with its own wrapper class", () => {
    const container = mount(ui.RxPopover, { open: true, class: "order-popover" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-popover")).toBe(true);
    expect(root.classList.contains("order-popover")).toBe(true);
    expect(container.querySelector(".rx-popover-content")).not.toBeNull();
  });

  it("RxTooltip keeps its wrapper class and the consumer's", () => {
    const container = mount(ui.RxTooltip, { text: "Hint", class: "order-tip" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-tooltip-wrapper")).toBe(true);
    expect(root.classList.contains("order-tip")).toBe(true);
  });

  it("RxDropdown keeps its root class and the consumer's", () => {
    const container = mount(ui.RxDropdown, { open: true, items: [{ label: "One" }], class: "order-menu" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-dropdown")).toBe(true);
    expect(root.classList.contains("order-menu")).toBe(true);
    expect(container.querySelector(".rx-dropdown-menu")).not.toBeNull();
  });

  it("RxModal keeps its backdrop class and the consumer's", () => {
    const container = mount(ui.RxModal, { open: true, class: "order-modal" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-modal-backdrop")).toBe(true);
    expect(root.classList.contains("order-modal")).toBe(true);
    expect(container.querySelector(".rx-modal-content")).not.toBeNull();
  });
});
