// @vitest-environment happy-dom
//
// A trigger slot that holds a button must not be wrapped in another button.
//
// RxPopover's trigger became a native <button> so the keyboard could reach it. When the slot then held an element the
// caller had already made interactive - the store passes an RxButton - the output was <button><button>. Browsers do
// not nest buttons: they split the markup, which leaves an extra empty focusable control in the tab order, a
// hydration mismatch between the two trees, and a click that lands on two elements.
//
// So these tests read the rendered structure rather than counting matches: the slot element comes through as given,
// nothing is a descendant of a button that is itself a button, the wrapper is not a button, and the default trigger
// is still one.
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { RxPopover } from "../src/ui/index.js";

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

/** Every button that has another button as an ancestor, which is the shape a browser splits. */
const nestedButtons = (root: HTMLElement): string[] =>
  Array.from(root.querySelectorAll("button"))
    .filter((button) => button.parentElement?.closest("button"))
    .map((button) => button.outerHTML.slice(0, 120));

describe("a popover whose trigger slot holds a button", () => {
  it("renders the slot element as given, with no button wrapped around it", async () => {
    const { root, flush } = mount(RxPopover, {}, {
      trigger: () => h("button", { type: "button", class: "store-cta", id: "cta" }, "Details"),
      default: () => "Body"
    });
    await flush();
    const popover = root() as HTMLElement;
    expect(nestedButtons(popover), "the popover rendered a button inside a button").toEqual([]);

    const wrapper = popover.firstElementChild as HTMLElement;
    expect(wrapper.tagName, "the trigger wrapper is a button again").toBe("DIV");
    expect(wrapper.classList.contains("rx-popover-trigger")).toBe(true);

    const buttons = Array.from(popover.querySelectorAll("button"));
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.id).toBe("cta");
    expect(buttons[0]?.className).toBe("store-cta");
    expect(buttons[0]?.textContent).toBe("Details");
  });

  it("toggles once when the caller's button is clicked, not once per nested element", async () => {
    const updates: unknown[] = [];
    const { root, flush } = mount(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, {
      trigger: () => h("button", { type: "button", id: "cta" }, "Details"),
      default: () => "Body"
    });
    await flush();
    click(root()?.querySelector("#cta") ?? null);
    await flush();
    expect(updates).toEqual([true]);
  });

  it("keeps the caller's element reachable by the keyboard, and its click opens the content", async () => {
    const updates: unknown[] = [];
    const { root, flush } = mount(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, {
      trigger: () => h("button", { type: "button", id: "cta" }, "Details"),
      default: () => "Body"
    });
    await flush();
    const cta = root()?.querySelector("#cta") as HTMLButtonElement;
    cta.focus();
    // The slot element is the focus target: it is a button of the caller's, not a span inside ours.
    expect(document.activeElement).toBe(cta);
    expect(cta.closest("button")).toBe(cta);
    // Enter on a focused button produces a click; the wrapper's handler is what turns it into the update.
    click(cta);
    await flush();
    expect(updates).toEqual([true]);
  });
});

describe("a popover with no trigger slot", () => {
  it("still renders its own button, labelled Toggle", async () => {
    const { root, flush } = mount(RxPopover, {});
    await flush();
    const trigger = root()?.firstElementChild as HTMLElement;
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.getAttribute("type")).toBe("button");
    expect(trigger.textContent).toBe("Toggle");
    expect(nestedButtons(root() as HTMLElement)).toEqual([]);
  });

  it("opens from that button, and closes again", async () => {
    const updates: unknown[] = [];
    const { root, flush, setProps } = mount(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, { default: () => "Body" });
    await flush();
    const trigger = root()?.firstElementChild as HTMLButtonElement;
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    await flush();
    expect(updates).toEqual([true]);

    await setProps({ open: true, "onUpdate:open": (value: unknown) => updates.push(value) });
    click(trigger);
    await flush();
    expect(updates).toEqual([true, false]);
  });
});
