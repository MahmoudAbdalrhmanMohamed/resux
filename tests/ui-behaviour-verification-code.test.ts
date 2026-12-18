// @vitest-environment happy-dom
//
// The one component that had never been rendered by a test: the pin-code field. Everything it is for lives in the
// interaction - the code a person types reaching the parent, the filtering its mode promises, the completion event
// an app hangs its verify request on, and the states it draws while that request is in flight.
//
// The field is one hidden native input plus decorative cells, which is why the assertions go through the input:
// that is the element a person actually types into and the one assistive technology reads.
import { afterEach, describe, expect, it, vi } from "vitest";
import { RxVerificationCode } from "../src/ui/index.js";
import { cleanupUi, click, mountUi, type, withReducedMotion } from "./helpers/ui-harness.js";

afterEach(cleanupUi);

const cells = (root: HTMLElement | null) => Array.from(root?.querySelectorAll(".rx-verification-code-cell") ?? []);
const input = (root: HTMLElement | null) => root?.querySelector("input") as HTMLInputElement;

describe("RxVerificationCode collects the code a person types", () => {
  it("renders one cell per length and shows the characters it holds", async () => {
    const { root, flush } = mountUi(RxVerificationCode, { length: 6, modelValue: "123" });
    await flush();
    const rootElement = root() as HTMLElement;
    expect(cells(rootElement)).toHaveLength(6);
    expect(rootElement.getAttribute("data-length")).toBe("6");
    const shown = cells(rootElement).map((cell) => cell.textContent);
    expect(shown.slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(cells(rootElement).filter((cell) => cell.getAttribute("data-filled") === "true")).toHaveLength(3);
  });

  it("emits the typed digits as the model and as a change", async () => {
    const models: unknown[] = [];
    const changes: unknown[] = [];
    const { root, flush } = mountUi(RxVerificationCode, {
      length: 6,
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => models.push(value),
      onChange: (value: unknown) => changes.push(value)
    });
    await flush();
    type(input(root()), "1234");
    await flush();
    expect(models).toEqual(["1234"]);
    expect(changes).toEqual(["1234"]);
  });

  it("keeps only digits in numeric mode and never more characters than the field holds", async () => {
    const models: unknown[] = [];
    const { root, flush } = mountUi(RxVerificationCode, {
      length: 4,
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => models.push(value)
    });
    await flush();
    const field = input(root());
    type(field, "12ab34");
    await flush();
    expect(models.at(-1)).toBe("1234");
    expect(field.value).toBe("1234");
    expect(field.getAttribute("inputmode")).toBe("numeric");
  });

  it("accepts letters in alphanumeric mode, upper-cased", async () => {
    const models: unknown[] = [];
    const { root, flush } = mountUi(RxVerificationCode, {
      length: 6,
      mode: "alphanumeric",
      modelValue: "",
      "onUpdate:modelValue": (value: unknown) => models.push(value)
    });
    await flush();
    const field = input(root());
    type(field, "ab12cd");
    await flush();
    expect(models.at(-1)).toBe("AB12CD");
    expect(field.getAttribute("autocapitalize")).toBe("characters");
  });

  it("emits complete once the last cell is filled", async () => {
    const complete = vi.fn();
    const { root, flush } = mountUi(RxVerificationCode, { length: 4, modelValue: "", onComplete: complete });
    await flush();
    type(input(root()), "12");
    await flush();
    expect(complete).not.toHaveBeenCalled();
    type(input(root()), "1234");
    await flush();
    expect(complete).toHaveBeenCalledWith("1234");
  });

  it("masks the cells and the input when asked to", async () => {
    const { root, flush } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", mask: true });
    await flush();
    expect(cells(root()).map((cell) => cell.textContent)).toEqual(["•", "•", "•", "•"]);
    expect(input(root()).getAttribute("type")).toBe("password");
  });

  it("carries the form field name and the accessible label onto the input", async () => {
    const { root, flush } = mountUi(RxVerificationCode, { length: 4, name: "otp", ariaLabel: "Six digit code" });
    await flush();
    const field = input(root());
    expect(field.getAttribute("name")).toBe("otp");
    expect(field.getAttribute("aria-label")).toBe("Six digit code");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
  });

  it("clicking the cells puts the caret in the field, and autofocus does it on mount", async () => {
    const { root, flush } = mountUi(RxVerificationCode, { length: 4 });
    await flush();
    (document.activeElement as HTMLElement | null)?.blur();
    click(cells(root())[0] ?? null);
    await flush();
    expect(document.activeElement).toBe(input(root()));

    (document.activeElement as HTMLElement | null)?.blur();
    const auto = mountUi(RxVerificationCode, { length: 4, autoFocus: true });
    await auto.flush();
    await auto.flush();
    expect(document.activeElement).toBe(input(auto.root()));
  });

  it("a disabled field cannot be typed into and says so", async () => {
    const models = vi.fn();
    const { root, flush } = mountUi(RxVerificationCode, { length: 4, disabled: true, "onUpdate:modelValue": models });
    await flush();
    const rootElement = root() as HTMLElement;
    expect(rootElement.getAttribute("data-disabled")).toBe("true");
    expect(input(rootElement).disabled).toBe(true);
    click(rootElement);
    await flush();
    expect(document.activeElement).not.toBe(input(rootElement));
  });
});

describe("RxVerificationCode draws the verification states it promises", () => {
  it("while verifying it replaces the cells with a polite status message", async () => {
    await withReducedMotion(true, async () => {
      const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "idle" });
      await flush();
      await setProps({ length: 4, modelValue: "1234", status: "verifying" });
      const rootElement = root() as HTMLElement;
      expect(rootElement.getAttribute("data-phase")).toBe("verifying");
      expect(cells(rootElement)).toHaveLength(0);
      const status = rootElement.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toContain("Verifying…");
    });
  });

  it("on success it shows the check and the success message", async () => {
    await withReducedMotion(true, async () => {
      const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "idle" });
      await flush();
      await setProps({ length: 4, modelValue: "1234", status: "success" });
      const rootElement = root() as HTMLElement;
      expect(rootElement.getAttribute("data-phase")).toBe("success");
      expect(rootElement.querySelector(".rx-verification-code-check")?.textContent).toBe("✓");
      expect(rootElement.textContent).toContain("Verified and secure");
    });
  });

  it("on error it shows the error text as an alert and marks the field invalid", async () => {
    const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "idle" });
    await flush();
    (document.activeElement as HTMLElement | null)?.blur();
    await setProps({ length: 4, modelValue: "1234", status: "error" });
    const rootElement = root() as HTMLElement;
    const alert = rootElement.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("The verification code is invalid");
    expect(input(rootElement).getAttribute("aria-invalid")).toBe("true");
    expect(input(rootElement).getAttribute("aria-describedby")).toBe(alert?.id);
  });

  it("returns to the editable field when the status goes back to idle", async () => {
    await withReducedMotion(true, async () => {
      const { root, flush, setProps } = mountUi(RxVerificationCode, { length: 4, modelValue: "1234", status: "error" });
      await flush();
      await setProps({ length: 4, modelValue: "1234", status: "idle" });
      const rootElement = root() as HTMLElement;
      expect(rootElement.getAttribute("data-phase")).toBe("input");
      expect(cells(rootElement)).toHaveLength(4);
      expect(input(rootElement).readOnly).toBe(false);
    });
  });
});
