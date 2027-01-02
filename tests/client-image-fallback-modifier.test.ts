import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// An image's `fallback` is not only a fallback element: it travels with the transform request so the image endpoint can
// answer with it instead of an error when the source is missing or the transform fails. The server writes it into the
// modifiers and the URL builder copies every modifier into the query, so a server-rendered image carries
// `&fallback=...`. The browser's copy of the same resolver did not write it, so the same image got two URLs and the
// fallback stopped working as soon as the browser rendered it.

describe("the image fallback travels with the transform request", () => {
  it("puts the fallback in the modifiers, as the server does", async () => {
    const results = await runClientEngineProbe(`
      const node = (attrs) => ({ type: "element", tag: "img", attrs, events: [], children: [] });
      const st = (name, value) => ({ kind: "static", name, value });
      const withFallback = resolveClientImageRenderInput(
        node([st("src", "https://cdn.test/a.jpg"), st("fallback", "https://cdn.test/b.jpg")]), {}, {}, "p1");
      t("the fallback is a modifier", withFallback.modifiers.fallback === "https://cdn.test/b.jpg",
        JSON.stringify(withFallback.modifiers));
      t("the fallback is still the fallback source", withFallback.fallbackSrc === "https://cdn.test/b.jpg",
        String(withFallback.fallbackSrc));
      const without = resolveClientImageRenderInput(
        node([st("src", "https://cdn.test/a.jpg")]), {}, {}, "p1");
      t("no fallback writes no modifier", !("fallback" in without.modifiers), JSON.stringify(without.modifiers));
    `);
    expectAllPass(results);
  });
});
