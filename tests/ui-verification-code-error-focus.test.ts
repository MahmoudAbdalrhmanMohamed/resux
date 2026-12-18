// @vitest-environment happy-dom
//
// A rejected code has to be re-typable. The docs promise that on status="error" the field takes focus back so the
// user can type again; the source switched to the error phase and left focus where it was, so after a failed
// verification the keyboard went nowhere and the field had to be found again with the mouse.
import { afterEach, describe, expect, it } from "vitest";
import { RxVerificationCode } from "../src/ui/index.js";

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


afterEach(() => {
  while (apps.length) apps.pop()?.();
  document.body.innerHTML = "";
});

const field = (root: HTMLElement | null) => root?.querySelector("input") as HTMLInputElement;

describe("RxVerificationCode hands focus back after a rejected code", () => {
  it("focuses the field when the status becomes error", async () => {
    const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "idle" });
    await flush();
    (document.activeElement as HTMLElement | null)?.blur();
    await setProps({ length: 4, modelValue: "1234", status: "error" });
    await flush();
    expect(document.activeElement).toBe(field(root()));
  });

  it("does not steal focus while the field is disabled", async () => {
    const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "idle", disabled: true });
    await flush();
    (document.activeElement as HTMLElement | null)?.blur();
    await setProps({ length: 4, modelValue: "1234", status: "error", disabled: true });
    await flush();
    expect(document.activeElement).not.toBe(field(root()));
  });
});
