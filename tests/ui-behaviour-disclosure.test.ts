// @vitest-environment happy-dom
//
// What the disclosure and overlay primitives are for: the thing they open, the thing they close, and the way a
// person without a mouse gets at them.
//
// The keyboard path is the reason this file exists. Every one of these components renders a trigger, and a trigger
// that cannot be reached from the keyboard is a dead end no attribute assertion can see, so the trigger is checked
// for the element it is (a native button) as well as for what it does.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RxAccordion, RxDropdown, RxModal, RxPopover, RxTabs, RxTooltip } from "../src/ui/index.js";
import { cleanupUi, click, mountUi, pointer } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

describe("RxPopover opens from its trigger and shows its content only while open", () => {
  it("clicking the trigger asks the parent to open it, and the content follows the open prop", async () => {
    const updates: unknown[] = [];
    const { root, flush, setProps } = mountUi(RxPopover, {
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    }, { trigger: () => "Details", default: () => "Popover body" });
    await flush();
    expect(root()?.textContent).not.toContain("Popover body");
    click(root()?.firstElementChild ?? null);
    await flush();
    expect(updates).toEqual([true]);

    await setProps({ open: true, "onUpdate:open": (value: unknown) => updates.push(value) });
    expect(root()?.querySelector(".rx-popover-content")?.textContent).toBe("Popover body");

    click(root()?.firstElementChild ?? null);
    await flush();
    expect(updates).toEqual([true, false]);
  });
});

describe("RxDropdown is a click-toggled action list", () => {
  it("the trigger asks to open, and the items only exist while open", async () => {
    const updates: unknown[] = [];
    const { root, flush, setProps } = mountUi(RxDropdown, {
      items: [{ label: "Rename" }, { label: "Delete" }],
      open: false,
      "onUpdate:open": (value: unknown) => updates.push(value)
    });
    await flush();
    expect(root()?.querySelectorAll(".rx-dropdown-item").length).toBe(0);
    click(root()?.firstElementChild ?? null);
    await flush();
    expect(updates).toEqual([true]);

    await setProps({ items: [{ label: "Rename" }, { label: "Delete" }], open: true, "onUpdate:open": (value: unknown) => updates.push(value) });
    expect(root()?.querySelectorAll(".rx-dropdown-item").length).toBe(2);
  });

  it("choosing an item runs its action and closes the list", async () => {
    const action = vi.fn();
    const updates: unknown[] = [];
    const { root, flush } = mountUi(RxDropdown, {
      items: [{ label: "Rename", action }, { label: "Delete" }],
      open: true,
      "onUpdate:open": (value: unknown) => updates.push(value)
    });
    await flush();
    const items = root()?.querySelectorAll(".rx-dropdown-item") ?? [];
    click(items[0] ?? null);
    await flush();
    expect(action).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([false]);
  });
});

describe("RxTooltip shows its text while the pointer is over the wrapper", () => {
  it("shows the text on enter, with the placement class, and removes it on leave", async () => {
    const { root, flush } = mountUi(RxTooltip, { text: "Copy link", placement: "bottom" }, { default: () => "Copy" });
    await flush();
    const wrapper = root() as HTMLElement;
    expect(wrapper.textContent).toBe("Copy");
    pointer(wrapper, "mouseenter");
    await flush();
    const bubble = wrapper.querySelector(".rx-tooltip");
    expect(bubble?.textContent).toBe("Copy link");
    expect(bubble?.classList.contains("rx-tooltip-bottom")).toBe(true);
    pointer(wrapper, "mouseleave");
    await flush();
    expect(wrapper.querySelector(".rx-tooltip")).toBeNull();
  });

  it("renders nothing extra when it has no text", async () => {
    const { root, flush } = mountUi(RxTooltip, {}, { default: () => "Copy" });
    await flush();
    pointer(root(), "mouseenter");
    await flush();
    expect(root()?.querySelector(".rx-tooltip")).toBeNull();
  });
});

describe("RxAccordion discloses its content when its header is activated", () => {
  it("starts closed, opens on a header click, and shows the state in the header glyph", async () => {
    const { root, flush } = mountUi(RxAccordion, { title: "Shipping" }, { default: () => "Arrives in 3 days" });
    await flush();
    const accordion = root() as HTMLElement;
    expect(accordion.textContent).not.toContain("Arrives in 3 days");
    const header = accordion.querySelector(".rx-accordion-header") as HTMLElement;
    expect(header.tagName).toBe("BUTTON");
    expect(header.textContent).toContain("Shipping");
    expect(header.textContent).toContain("+");
    click(header);
    await flush();
    expect(root()?.textContent).toContain("Arrives in 3 days");
    expect(root()?.querySelector(".rx-accordion-header")?.textContent).toContain("−");
  });

  it("the open prop sets the initial state, and a later prop change does not move it (documented limit)", async () => {
    const { root, flush, setProps } = mountUi(RxAccordion, { title: "Shipping", open: true }, { default: () => "Body" });
    await flush();
    expect(root()?.textContent).toContain("Body");
    await setProps({ title: "Shipping", open: false });
    // Documented: "The implementation creates internal state from props.open during setup. It does not watch later
    // open prop changes." The test pins that limit so it cannot change without the docs changing.
    expect(root()?.textContent).toContain("Body");
    click(root()?.querySelector(".rx-accordion-header") ?? null);
    await flush();
    expect(root()?.textContent).not.toContain("Body");
  });
});

describe("RxTabs is a selection primitive and says so", () => {
  it("renders one button per item, marks the selected key, and emits the key that was clicked", async () => {
    const updates: unknown[] = [];
    const { root, flush, setProps } = mountUi(RxTabs, {
      items: [{ label: "Overview", key: "overview" }, { label: "Billing", key: "billing" }],
      modelValue: "overview",
      "onUpdate:modelValue": (value: unknown) => updates.push(value)
    });
    await flush();
    const buttons = Array.from(root()?.querySelectorAll(".rx-tab-btn") ?? []) as HTMLElement[];
    expect(buttons.map((button) => button.tagName)).toEqual(["BUTTON", "BUTTON"]);
    expect(buttons[0]?.classList.contains("active")).toBe(true);
    expect(buttons[1]?.classList.contains("active")).toBe(false);
    click(buttons[1] ?? null);
    await flush();
    expect(updates).toEqual(["billing"]);

    await setProps({ items: [{ label: "Overview", key: "overview" }, { label: "Billing", key: "billing" }], modelValue: "billing", "onUpdate:modelValue": (value: unknown) => updates.push(value) });
    const after = Array.from(root()?.querySelectorAll(".rx-tab-btn") ?? []) as HTMLElement[];
    expect(after[1]?.classList.contains("active")).toBe(true);
  });
});

describe("RxModal closes the ways it says it closes", () => {
  const body = { default: () => "Are you sure?" };

  it("renders nothing while closed and the backdrop and content while open", async () => {
    const { root, flush, setProps } = mountUi(RxModal, { open: false, title: "Confirm" }, body);
    await flush();
    expect(root()).toBeNull();
    await setProps({ open: true, title: "Confirm" });
    const backdrop = root() as HTMLElement;
    expect(backdrop.classList.contains("rx-modal-backdrop")).toBe(true);
    expect(backdrop.textContent).toContain("Confirm");
    expect(backdrop.textContent).toContain("Are you sure?");
  });

  it("a backdrop click closes it, and a click inside the content does not", async () => {
    const events: string[] = [];
    const handler = vi.fn();
    const { root, flush } = mountUi(RxModal, {
      open: true,
      onClick: handler,
      "onUpdate:open": (value: unknown) => events.push(`open:${String(value)}`),
      onClose: () => events.push("close")
    }, body);
    await flush();
    const backdrop = root() as HTMLElement;
    const content = backdrop.querySelector(".rx-modal-content") as HTMLElement;
    click(content);
    await flush();
    expect(events).toEqual([]);
    expect(handler).toHaveBeenCalledTimes(1);

    click(backdrop);
    await flush();
    expect(events).toEqual(["open:false", "close"]);
  });
});
