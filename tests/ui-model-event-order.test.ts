// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { RxDatePicker, RxInput, RxSelect, RxSwitch, RxTextarea } from "../src/ui/index.js";

const mounted: Array<() => void> = [];

afterEach(() => {
  while (mounted.length) mounted.pop()?.();
  document.body.innerHTML = "";
});

type Harness = { container: HTMLElement; seen: unknown[]; model: { value: unknown }; flush: () => Promise<void> };

/**
 * Mounts a component with v-model and one listener on the tag, and records what that listener saw.
 * A listener passed on the tag must observe the value the user chose, like a native control with v-model.
 */
function mountWithListener(component: unknown, options: {
  props?: Record<string, unknown>;
  event: string;
  initial?: unknown;
}): Harness {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const model = ref(options.initial ?? "");
  const seen: unknown[] = [];
  const app = createApp(defineComponent({
    setup() {
      return () => h(component as never, {
        ...options.props,
        modelValue: model.value,
        "onUpdate:modelValue": (value: unknown) => { model.value = value as never; },
        [options.event]: () => { seen.push(model.value); }
      });
    }
  }));
  app.mount(container);
  mounted.push(() => app.unmount());
  return { container, seen, model, flush: () => nextTick() };
}

describe("a listener on the tag sees the value the user chose", () => {
  it("RxSelect @change", async () => {
    const { container, seen, model } = mountWithListener(RxSelect, {
      props: { options: ["Cairo", "Alexandria"], placeholder: "" },
      event: "onChange",
      initial: "Cairo"
    });
    const select = container.querySelector("select") as HTMLSelectElement;
    select.value = "Alexandria";
    select.dispatchEvent(new Event("change"));
    await nextTick();
    expect(model.value).toBe("Alexandria");
    expect(seen).toEqual(["Alexandria"]);
  });

  it("RxInput @input", async () => {
    const { container, seen, model } = mountWithListener(RxInput, { event: "onInput" });
    const input = container.querySelector("input") as HTMLInputElement;
    input.value = "typed";
    input.dispatchEvent(new Event("input"));
    await nextTick();
    expect(model.value).toBe("typed");
    expect(seen).toEqual(["typed"]);
  });

  it("RxTextarea @input", async () => {
    const { container, seen } = mountWithListener(RxTextarea, { event: "onInput" });
    const textarea = container.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = "long text";
    textarea.dispatchEvent(new Event("input"));
    await nextTick();
    expect(seen).toEqual(["long text"]);
  });

  it("RxDatePicker @input", async () => {
    const { container, seen } = mountWithListener(RxDatePicker, { event: "onInput" });
    const input = container.querySelector("input") as HTMLInputElement;
    input.value = "2026-12-14";
    input.dispatchEvent(new Event("input"));
    await nextTick();
    expect(seen).toEqual(["2026-12-14"]);
  });

  it("RxSwitch @click", async () => {
    const { container, seen, model } = mountWithListener(RxSwitch, { event: "onClick", initial: false });
    const button = container.querySelector("button") as HTMLButtonElement;
    button.click();
    await nextTick();
    expect(model.value).toBe(true);
    expect(seen).toEqual([true]);
  });
});
