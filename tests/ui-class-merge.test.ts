// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h } from "vue";
import { RxDropdown, RxIcon, RxModal, RxPopover, RxSkeleton, RxTooltip } from "../src/ui/index.js";

const mounted: Array<() => void> = [];
afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
});

function mount(component: unknown, props: Record<string, unknown>, slots: Record<string, () => unknown> = {}): HTMLElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const app = createApp(defineComponent({ setup: () => () => h(component as never, props, slots) }));
  app.mount(container);
  mounted.push(() => app.unmount());
  return container;
}

describe("a consumer's class adds to the component's own class", () => {
  it("RxPopover keeps rx-popover on its root next to the consumer's class", () => {
    const container = mount(RxPopover, { open: true, class: "order-popover" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-popover")).toBe(true);
    expect(root.classList.contains("order-popover")).toBe(true);
    expect(container.querySelector(".rx-popover-content")).not.toBeNull();
  });

  it("RxDropdown keeps rx-dropdown on its root next to the consumer's class", () => {
    const container = mount(RxDropdown, { open: true, class: "order-menu", items: [{ label: "One" }] });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-dropdown")).toBe(true);
    expect(root.classList.contains("order-menu")).toBe(true);
    expect(container.querySelector(".rx-dropdown-menu")).not.toBeNull();
  });

  it("RxModal keeps rx-modal-backdrop on its root next to the consumer's class", () => {
    const container = mount(RxModal, { open: true, class: "order-modal" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-modal-backdrop")).toBe(true);
    expect(root.classList.contains("order-modal")).toBe(true);
    expect(container.querySelector(".rx-modal-content")).not.toBeNull();
  });

  it("RxTooltip keeps rx-tooltip-wrapper on its root next to the consumer's class", () => {
    const container = mount(RxTooltip, { text: "Hint", class: "order-tip" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-tooltip-wrapper")).toBe(true);
    expect(root.classList.contains("order-tip")).toBe(true);
  });

  it("RxIcon keeps rx-icon and the consumer's class", () => {
    const container = mount(RxIcon, { name: "check", class: "order-icon" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-icon")).toBe(true);
    expect(root.classList.contains("order-icon")).toBe(true);
  });

  it("RxSkeleton keeps rx-skeleton and the consumer's class", () => {
    const container = mount(RxSkeleton, { class: "order-skeleton" });
    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("rx-skeleton")).toBe(true);
    expect(root.classList.contains("order-skeleton")).toBe(true);
  });

  it("RxIcon keeps a consumer's style next to its own", () => {
    const container = mount(RxIcon, { name: "check", style: { marginLeft: "4px" } });
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.marginLeft).toBe("4px");
    expect(root.style.fontSize).not.toBe("");
  });
});

describe("a click inside RxModal's content", () => {
  it("does not close the modal and runs the consumer's handler once", () => {
    let clicks = 0;
    const closes: string[] = [];
    const container = mount(
      RxModal,
      { open: true, onClick: () => (clicks += 1), onClose: () => closes.push("close") },
      { default: () => h("p", { id: "inside" }, "Body") }
    );

    const content = container.querySelector(".rx-modal-content") as HTMLElement;
    const inner = container.querySelector("#inside") as HTMLElement;
    inner.click();

    expect(closes).toHaveLength(0);
    expect(clicks).toBe(1);
    expect(content).not.toBeNull();
  });

  it("closes the modal and runs the consumer's handler once when the backdrop itself is clicked", () => {
    let clicks = 0;
    const closes: string[] = [];
    const container = mount(RxModal, { open: true, onClick: () => (clicks += 1), onClose: () => closes.push("close") });

    const backdrop = container.querySelector(".rx-modal-backdrop") as HTMLElement;
    backdrop.click();

    expect(closes).toHaveLength(1);
    expect(clicks).toBe(1);
  });
});
