// @vitest-environment happy-dom
//
// What the form controls are for: the value a person enters reaches the parent's state, in the shape the docs
// promise, and the control that cannot be used says so through the platform instead of swallowing input.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RxDatePicker, RxInput, RxSelect, RxSwitch, RxTextarea } from "../src/ui/index.js";
import { cleanupUi, click, mountUi, type } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

describe("RxInput hands the typed value to the parent", () => {
  it("emits the string the user typed, and shows the bound value", async () => {
    const seen: unknown[] = [];
    const { root, flush, setProps } = mountUi(RxInput, {
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => seen.push(value)
    });
    await flush();
    const input = root() as HTMLInputElement;
    type(input, "hello");
    await flush();
    // Documented: the handler emits HTMLInputElement.value, a string, even for type="number".
    expect(seen).toEqual(["hello"]);
    await setProps({ modelValue: "hello", "onUpdate:modelValue": (value: unknown) => seen.push(value) });
    expect(input.value).toBe("hello");
  });

  it("passes type and placeholder to the native input and keeps the disabled state native", async () => {
    const seen = vi.fn();
    const { root, flush } = mountUi(RxInput, { type: "email", placeholder: "you@example.com", disabled: true, "onUpdate:modelValue": seen });
    await flush();
    const input = root() as HTMLInputElement;
    expect(input.getAttribute("type")).toBe("email");
    expect(input.getAttribute("placeholder")).toBe("you@example.com");
    expect(input.disabled).toBe(true);
    expect(input.classList.contains("rx-input")).toBe(true);
  });

  it("unstyled drops the class and keeps the input", async () => {
    const { root, flush } = mountUi(RxInput, { unstyled: true });
    await flush();
    expect((root() as HTMLInputElement).tagName).toBe("INPUT");
    expect((root() as HTMLInputElement).className).toBe("");
  });
});

describe("RxTextarea hands the typed value to the parent", () => {
  it("emits the textarea's value and applies rows", async () => {
    const seen: unknown[] = [];
    const { root, flush } = mountUi(RxTextarea, { rows: 6, "onUpdate:modelValue": (value: unknown) => seen.push(value) });
    await flush();
    const textarea = root() as HTMLTextAreaElement;
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea.getAttribute("rows")).toBe("6");
    expect(textarea.classList.contains("rx-textarea")).toBe(true);
    type(textarea, "two\nlines");
    await flush();
    expect(seen).toEqual(["two\nlines"]);
  });
});

describe("RxSelect reports the chosen option's value, not its position", () => {
  it("maps the selected index past the placeholder onto the option that was chosen", async () => {
    const seen: unknown[] = [];
    const { root, flush } = mountUi(RxSelect, {
      options: ["Cairo", "Alexandria"],
      placeholder: "Pick a city",
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => seen.push(value)
    });
    await flush();
    const select = root()?.querySelector("select") as HTMLSelectElement;
    select.value = "Alexandria";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    // A placeholder shifts every option by one; emitting the index would say "Cairo" here.
    expect(seen).toEqual(["Alexandria"]);
  });

  it("reports the object form's value, and refuses to select a disabled option", async () => {
    const seen: unknown[] = [];
    const { root, flush } = mountUi(RxSelect, {
      options: [{ label: "Free", value: "free" }, { label: "Pro", value: "pro", disabled: true }],
      placeholder: "",
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => seen.push(value)
    });
    await flush();
    const options = Array.from(root()?.querySelectorAll("option") ?? []) as HTMLOptionElement[];
    expect(options.map((option) => option.value)).toEqual(["free", "pro"]);
    expect(options[1]?.disabled).toBe(true);
    const select = root()?.querySelector("select") as HTMLSelectElement;
    select.value = "free";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(seen).toEqual(["free"]);
  });

  it("marks the bound option as selected before any script runs", async () => {
    const { root, flush } = mountUi(RxSelect, { options: ["Cairo", "Alexandria"], placeholder: "", modelValue: "Alexandria" });
    await flush();
    const selected = root()?.querySelector("option[selected]") as HTMLOptionElement | null;
    expect(selected?.value).toBe("Alexandria");
  });

  it("unstyled renders the bare select with the consumer's attributes on it", async () => {
    const { root, flush } = mountUi(RxSelect, { options: ["One"], placeholder: "", unstyled: true, id: "pick" });
    await flush();
    const rootElement = root() as HTMLElement;
    expect(rootElement.tagName).toBe("SELECT");
    expect(rootElement.id).toBe("pick");
    expect(rootElement.classList.contains("rx-select-native")).toBe(false);
  });
});

describe("RxSwitch is a switch, not a checkbox pretending", () => {
  it("announces its state and emits the opposite value when activated", async () => {
    const seen: unknown[] = [];
    const { root, flush, setProps } = mountUi(RxSwitch, {
      modelValue: false,
      "onUpdate:modelValue": (value: unknown) => seen.push(value)
    });
    await flush();
    const button = root() as HTMLButtonElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("role")).toBe("switch");
    expect(button.getAttribute("aria-checked")).toBe("false");
    expect(button.getAttribute("data-state")).toBe("unchecked");
    click(button);
    await flush();
    expect(seen).toEqual([true]);

    await setProps({ modelValue: true, "onUpdate:modelValue": (value: unknown) => seen.push(value) });
    expect(button.getAttribute("aria-checked")).toBe("true");
    expect(button.classList.contains("checked")).toBe(true);
  });

  it("a disabled switch does not emit", async () => {
    const seen = vi.fn();
    const { root, flush } = mountUi(RxSwitch, { modelValue: false, disabled: true, "onUpdate:modelValue": seen });
    await flush();
    const button = root() as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    click(button);
    await flush();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("RxDatePicker is a native date field with a Date-tolerant value", () => {
  it("renders a Date as its UTC calendar date and emits the string the user picks", async () => {
    const seen: unknown[] = [];
    const { root, flush } = mountUi(RxDatePicker, {
      modelValue: new Date("2026-03-04T22:00:00Z"),
      "onUpdate:modelValue": (value: unknown) => seen.push(value)
    });
    await flush();
    const input = root() as HTMLInputElement;
    expect(input.getAttribute("type")).toBe("date");
    expect(input.value).toBe("2026-03-04");
    type(input, "2026-05-06");
    await flush();
    expect(seen).toEqual(["2026-05-06"]);
  });

  it("renders an unusable Date as an empty field instead of throwing", async () => {
    const { root, flush } = mountUi(RxDatePicker, { modelValue: new Date("nonsense") });
    await flush();
    expect((root() as HTMLInputElement).value).toBe("");
  });
});
