// @vitest-environment happy-dom
//
// A <button> with no type is a submit button. Every one of these components renders a button that is not a form
// action - an accordion's disclosure header, an alert's dismiss control, a dropdown's trigger, a tab selector - so
// inside a form each of them submitted it. A person dismissing an alert or opening an accordion in a form lost the
// form's contents to a navigation they never asked for.
//
// The docs already say the accordion's trigger is a native <button type="button">, and the other three are the same
// pattern one line away, so this is one bug class rather than four: the sweep is the test, and RxButton and RxSwitch
// are in it as guards for the two components that already got it right.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineComponent, h, nextTick, reactive, type Component } from "vue";
import { RxAccordion, RxAlert, RxButton, RxDropdown, RxSwitch, RxTabs } from "../src/ui/index.js";

const apps: Array<() => void> = [];
afterEach(() => {
  while (apps.length) apps.pop()?.();
  document.body.innerHTML = "";
});

/** Mounts the component inside a form and returns the form, so a submit can be counted. */
function mountInForm(component: Component, props: Record<string, unknown> = {}, slots: Record<string, () => unknown> = {}) {
  const form = document.createElement("form");
  document.body.appendChild(form);
  const submitted = vi.fn();
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    submitted();
  });
  const current = reactive<Record<string, unknown>>({ ...props });
  const app = createApp(defineComponent({ setup: () => () => h(component as never, current, slots as never) }));
  app.mount(form);
  apps.push(() => app.unmount());
  return { form, submitted, flush: () => nextTick(), root: () => form.firstElementChild as HTMLElement | null };
}

const click = (element: Element | null) => {
  if (!element) throw new Error("click() needs an element");
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
};

describe("no component button submits the form it is in", () => {
  it("an accordion header opens the accordion without submitting", async () => {
    const { root, submitted, flush } = mountInForm(RxAccordion, { title: "Shipping" }, { default: () => "Body" });
    await flush();
    const header = root()?.querySelector(".rx-accordion-header") as HTMLButtonElement;
    expect(header.getAttribute("type")).toBe("button");
    click(header);
    await flush();
    expect(submitted).not.toHaveBeenCalled();
    expect(root()?.textContent).toContain("Body");
  });

  it("an alert's dismiss button dismisses without submitting", async () => {
    const dismissed = vi.fn();
    const { root, submitted, flush } = mountInForm(RxAlert, { dismissible: true, onDismiss: dismissed }, { default: () => "Saved" });
    await flush();
    const close = root()?.querySelector(".rx-alert-close") as HTMLButtonElement;
    expect(close.getAttribute("type")).toBe("button");
    click(close);
    await flush();
    expect(dismissed).toHaveBeenCalledTimes(1);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("a dropdown's default trigger opens the list without submitting", async () => {
    const { root, submitted, flush } = mountInForm(RxDropdown, { items: [{ label: "One" }] });
    await flush();
    const trigger = root()?.querySelector("button") as HTMLButtonElement;
    expect(trigger.getAttribute("type")).toBe("button");
    click(trigger);
    await flush();
    expect(submitted).not.toHaveBeenCalled();
  });

  it("a tab button selects without submitting", async () => {
    const updates: unknown[] = [];
    const { root, submitted, flush } = mountInForm(RxTabs, {
      items: [{ label: "One", key: "one" }, { label: "Two", key: "two" }],
      modelValue: "one",
      "onUpdate:modelValue": (value: unknown) => updates.push(value)
    });
    await flush();
    const buttons = Array.from(root()?.querySelectorAll(".rx-tab-btn") ?? []) as HTMLButtonElement[];
    expect(buttons[1]?.getAttribute("type")).toBe("button");
    click(buttons[1] ?? null);
    await flush();
    expect(updates).toEqual(["two"]);
    expect(submitted).not.toHaveBeenCalled();
  });

  it("RxButton and RxSwitch still do not submit (the guard)", async () => {
    const button = mountInForm(RxButton, {}, { default: () => "Save" });
    await button.flush();
    click(button.root());
    await button.flush();
    expect(button.submitted).not.toHaveBeenCalled();

    const toggle = mountInForm(RxSwitch, { modelValue: false });
    await toggle.flush();
    click(toggle.root());
    await toggle.flush();
    expect(toggle.submitted).not.toHaveBeenCalled();
  });
});
