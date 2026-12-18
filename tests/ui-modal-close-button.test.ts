// @vitest-environment happy-dom
//
// The modal says it closes two ways: a click on the backdrop, and the built-in × button. Only the backdrop existed,
// so the only control inside the dialog could not dismiss it, and on a small screen - where the backdrop is a thin
// strip around the content - closing meant hitting that strip.
import { afterEach, describe, expect, it } from "vitest";
import { RxModal } from "../src/ui/index.js";

import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";

// Self-contained mount, so this file applies to main on its own.
const apps: Array<() => void> = [];
function mountUi(component: Component, props: Record<string, unknown> = {}, slots: Record<string, () => unknown> = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const current = reactive<Record<string, unknown>>({ ...props });
  const app = createApp(defineComponent({ setup: () => () => h(component as never, current, slots as never) }));
  app.mount(container);
  apps.push(() => app.unmount());
  return {
    root: () => container.firstElementChild as HTMLElement | null,
    flush: () => nextTick(),
    async setProps(next: Record<string, unknown>) {
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, next);
      await nextTick();
    }
  };
}

const click = (element: Element | null) => {
  if (!element) throw new Error("click() needs an element");
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

afterEach(() => {
  while (apps.length) apps.pop()?.();
  document.body.innerHTML = "";
});

describe("RxModal's built-in close button", () => {
  it("renders a × button inside the content and closes the modal when it is clicked", async () => {
    const events: string[] = [];
    const { root, flush } = mountUi(RxModal, {
      open: true,
      "onUpdate:open": (value: unknown) => events.push(`open:${String(value)}`),
      onClose: () => events.push("close")
    }, { default: () => "Are you sure?" });
    await flush();
    const content = root()?.querySelector(".rx-modal-content") as HTMLElement;
    const close = content.querySelector(".rx-modal-close") as HTMLButtonElement | null;
    expect(close, "the documented close button is missing from the modal").not.toBeNull();
    expect(close?.tagName).toBe("BUTTON");
    expect(close?.getAttribute("type")).toBe("button");
    expect(close?.textContent).toBe("×");
    click(close);
    await flush();
    expect(events).toEqual(["open:false", "close"]);
  });

  it("closing from the button does not also fire the backdrop's close twice", async () => {
    const events: string[] = [];
    const { root, flush } = mountUi(RxModal, {
      open: true,
      "onUpdate:open": (value: unknown) => events.push(`open:${String(value)}`),
      onClose: () => events.push("close")
    }, { default: () => "Body" });
    await flush();
    click(root()?.querySelector(".rx-modal-close") ?? null);
    await flush();
    expect(events).toEqual(["open:false", "close"]);
  });
});
