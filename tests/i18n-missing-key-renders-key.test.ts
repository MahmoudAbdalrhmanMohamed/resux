import { describe, expect, it } from "vitest";
import { translateText } from "../src/i18n/shared.js";

// A translation that is not in the catalog has to render the key, not an empty string. An empty string is silent: the
// section looks broken and nothing says which message is missing, while the key names it in the page and in a
// screenshot.
//
// What is unique here is the number and boolean branch: rendering the key instead of `String(raw)` fails only the last
// case below. The key fallback itself was already pinned, by `translateText(config, "ar", "demo.missing")` in
// tests/i18n.test.ts, so the first two cases below restate that assertion rather than adding to it. The record on
// PR #594 said nothing pinned it; that was wrong and is corrected there.
const config = (messages: Record<string, Record<string, unknown>>, fallbackLocale = "en") =>
  ({ messages, fallbackLocale, locales: [], defaultLocale: "en" }) as never;

describe("a translation that is not in the catalog", () => {
  it("renders the key itself", () => {
    expect(translateText(config({ en: {} }), "en", "greeting")).toBe("greeting");
  });

  it("renders the key for a locale with no catalog at all", () => {
    expect(translateText(config({ en: {} }), "ar", "cart.empty")).toBe("cart.empty");
  });

  // A control, not new coverage: the fallback-locale assertion repeats what tests/i18n.test.ts already holds for a
  // locale with no message. It is here so the cases above read as a set, and it would fail if the key fallback started
  // swallowing messages that do resolve.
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
