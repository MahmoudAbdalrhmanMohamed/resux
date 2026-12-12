import { describe, expect, it } from "vitest";
import { ref, computed } from "resuxjs/reactivity";
import { translateText, type ResuxI18nRuntimeConfig } from "../src/i18n/shared.js";

// Templates unwrap Resux refs, but a ref passed inside an interpolation params object did not: t("greeting", { name })
// rendered "[object Object]" because the message formatter stringified the ref itself. The docs promise template
// unwrapping, so the params object unwraps the same way.

const config: ResuxI18nRuntimeConfig = {
  defaultLocale: "en",
  fallbackLocale: "en",
  strategy: "prefix_except_default",
  locales: [{ code: "en", name: "English", dir: "ltr" }],
  messages: {
    en: {
      greeting: "Hello, {name}!",
      pair: "{first} and {second}",
      count: "You have {count} items",
    },
  },
} as ResuxI18nRuntimeConfig;

describe("a ref inside i18n params", () => {
  it("renders the ref's value instead of [object Object]", () => {
    const name = ref("Ada");
    const text = translateText(config, "en", "greeting", { name });
    expect(text).toBe("Hello, Ada!");
    expect(text).not.toContain("[object Object]");
  });

  it("follows a computed value and reads its current value on every call", () => {
    const first = computed(() => "Ada");
    expect(translateText(config, "en", "greeting", { name: first })).toBe("Hello, Ada!");
  });

  it("handles a ref next to a plain value", () => {
    const first = ref("Ada");
    expect(translateText(config, "en", "pair", { first, second: "Grace" })).toBe("Ada and Grace");
  });

  it("keeps plain values and numbers exactly as before", () => {
    expect(translateText(config, "en", "greeting", { name: "Ada" })).toBe("Hello, Ada!");
    expect(translateText(config, "en", "count", { count: 3 })).toBe("You have 3 items");
  });

  it("leaves a placeholder in place when the value is missing", () => {
    expect(translateText(config, "en", "greeting", {})).toBe("Hello, {name}!");
    expect(translateText(config, "en", "greeting", { name: ref(undefined as unknown as string) })).toBe("Hello, {name}!");
  });
});
