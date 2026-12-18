// @vitest-environment happy-dom
//
// Two styling hooks the docs name but the components never rendered, so a consumer's CSS targeting them did nothing:
// `open` on an open accordion's root, and `rx-dropdown-trigger` on the dropdown's trigger. Both are one class token
// on markup that is already rendered - the docs were promising the hook, not a feature - so the source is what moves.
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { RxAccordion, RxDropdown } from "../src/ui/index.js";

const apps: Array<() => void> = [];
afterEach(() => {
  while (apps.length) apps.pop()?.();
  document.body.innerHTML = "";
});

function mount(component: Component, props: Record<string, unknown> = {}, slots: Record<string, () => unknown> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const current = reactive<Record<string, unknown>>({ ...props });
  const app = createApp(defineComponent({ setup: () => () => h(component as never, current, slots as never) }));
  app.mount(container);
  apps.push(() => app.unmount());
  return { root: () => container.firstElementChild as HTMLElement | null, flush: () => nextTick() };
}

const click = (element: Element | null) => {
  if (!element) throw new Error("click() needs an element");
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

describe("the styling hooks the docs name are actually rendered", () => {
  it("an open accordion carries `open` on its root, and a closed one does not", async () => {
    const { root, flush } = mount(RxAccordion, { title: "Shipping" }, { default: () => "Body" });
    await flush();
    expect(root()?.classList.contains("open")).toBe(false);
    click(root()?.querySelector(".rx-accordion-header") ?? null);
    await flush();
    expect(root()?.classList.contains("open")).toBe(true);
    click(root()?.querySelector(".rx-accordion-header") ?? null);
    await flush();
    expect(root()?.classList.contains("open")).toBe(false);
  });

  it("the dropdown's trigger carries rx-dropdown-trigger", async () => {
    const { root, flush } = mount(RxDropdown, { items: [{ label: "One" }] });
    await flush();
    const trigger = root()?.firstElementChild as HTMLElement;
    expect(trigger.classList.contains("rx-dropdown-trigger")).toBe(true);
  });
});
