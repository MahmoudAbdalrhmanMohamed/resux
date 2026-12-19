// @vitest-environment happy-dom
//
// The popover's trigger has to be something the keyboard can reach, and it has to be one control, not two.
//
// The trigger became a native <button> so a keyboard user could open the popover at all. That was right for the
// default trigger and wrong for a caller's: wrapping the slot in our button turned a slot holding a button into
// <button><button>, which browsers split into two focusable controls. The rule now is that the slot element is
// rendered as given and is itself the thing that takes focus, while the default trigger is still our button.
//
// The test asserts the element, because the element is the whole difference: a programmatic focus() succeeds on a div
// too, which is why "it can be focused" alone is not the assertion.
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { RxPopover } from "../src/ui/index.js";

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

describe("RxPopover's trigger is reachable with the keyboard", () => {
  it("renders the caller's element as given, and that element is what takes focus", async () => {
    const updates: unknown[] = [];
    const { root, flush } = mountUi(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, { trigger: () => h("button", { type: "button", id: "cta" }, "Details"), default: () => "Body" });
    await flush();
    const cta = root()?.querySelector("#cta") as HTMLButtonElement;
    expect(cta.tagName).toBe("BUTTON");
    expect(cta.closest("button")).toBe(cta);
    cta.focus();
    expect(document.activeElement).toBe(cta);
    click(cta);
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

  it("an unstyled popover still reaches its slot element", async () => {
    const { root, flush } = mountUi(RxPopover, { unstyled: true }, { trigger: () => h("button", { id: "cta" }, "Details") });
    await flush();
    const cta = root()?.querySelector("#cta") as HTMLButtonElement;
    expect(cta).not.toBeNull();
    expect(cta.closest("button")).toBe(cta);
    expect((root()?.firstElementChild as HTMLElement).className).toBe("");
  });
});
