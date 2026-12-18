// @vitest-environment happy-dom
//
// The popover's trigger has to be something the keyboard can reach. The docs say the component "always renders its
// own <button type=\"button\"> around the trigger slot"; the source rendered a div with a click listener, so a
// keyboard user could tab past the popover and never open it, and a screen reader had no control to announce.
//
// The test asserts the element, because the element is the whole difference: a div with a click handler and a button
// with a click handler behave identically for a mouse and not at all alike for anything else. A programmatic
// focus() call succeeds on a div too, which is why "it can be focused" is not the assertion.
import { afterEach, describe, expect, it } from "vitest";
import { RxPopover } from "../src/ui/index.js";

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

describe("RxPopover's trigger is a native button", () => {
  it("renders a button element carrying the documented trigger class, and it still toggles on a click", async () => {
    const updates: unknown[] = [];
    const { root, flush } = mountUi(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, { trigger: () => "Details", default: () => "Body" });
    await flush();
    const trigger = root()?.firstElementChild as HTMLElement;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("type")).toBe("button");
    expect(trigger.classList.contains("rx-popover-trigger")).toBe(true);
    expect(trigger.textContent).toBe("Details");
    click(trigger);
    await flush();
    expect(updates).toEqual([true]);
  });

  it("falls back to a button labelled Toggle when there is no trigger slot", async () => {
    const { root, flush } = mountUi(RxPopover, {});
    await flush();
    const trigger = root()?.firstElementChild as HTMLElement;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.textContent).toBe("Toggle");
  });

  it("an unstyled popover still has a button trigger", async () => {
    const { root, flush } = mountUi(RxPopover, { unstyled: true }, { trigger: () => "Details" });
    await flush();
    const trigger = root()?.firstElementChild as HTMLElement;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.className).toBe("");
  });
});
