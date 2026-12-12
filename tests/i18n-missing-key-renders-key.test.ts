import { describe, expect, it } from "vitest";
import { translateText } from "../src/i18n/shared.js";

// A translation that is not in the catalog has to render the key, not an empty string. An empty string is silent: the
// section looks broken and nothing says which message is missing, while the key names it in the page and in a
// screenshot. Nothing pinned this before, and changing the fallback to "" passed every i18n test in the suite.
const config = (messages: Record<string, Record<string, unknown>>, fallbackLocale = "en") =>
  ({ messages, fallbackLocale, locales: [], defaultLocale: "en" }) as never;

describe("a translation that is not in the catalog", () => {
  it("renders the key itself", () => {
    expect(translateText(config({ en: {} }), "en", "greeting")).toBe("greeting");
  });

  it("renders the key for a locale with no catalog at all", () => {
    expect(translateText(config({ en: {} }), "ar", "cart.empty")).toBe("cart.empty");
  });

  it("still resolves a key that is there, including through the fallback locale", () => {
    const messages = { en: { greeting: "hello", nested: { title: "Nested" } }, ar: {} };
    expect(translateText(config(messages), "en", "greeting")).toBe("hello");
    expect(translateText(config(messages), "en", "nested.title")).toBe("Nested");
    // No Arabic message, so the fallback locale answers rather than the key.
    expect(translateText(config(messages), "ar", "greeting")).toBe("hello");
  });

  it("renders a number and a boolean message as text, and interpolates a string one", () => {
    const messages = { en: { count: 3, flag: true, greet: "hi {name}" } };
    expect(translateText(config(messages), "en", "count")).toBe("3");
    expect(translateText(config(messages), "en", "flag")).toBe("true");
    expect(translateText(config(messages), "en", "greet", { name: "Sam" })).toBe("hi Sam");
  });
});
