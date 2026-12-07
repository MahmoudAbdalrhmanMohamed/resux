import { describe, expect, it } from "vitest";
import { buildLlmsFullTxt, htmlToText } from "../src/aeo/llms.js";
import { analyzeHtml } from "../src/geo/delivery.js";

/**
 * The text a page contributes to the AI delivery report and to llms-full.txt is the text a reader sees, never head
 * text. A `<title>` describes a page; it is not content, and a page whose body is empty must not be reported as
 * carrying text just because it has a title.
 */
const titleOnly =
  '<!doctype html><html><head><title>Dashboard</title>'
  + '<meta name="description" content="Private dashboard"></head>'
  + '<body><div id="app"></div><script type="module" src="/__resux/client.mjs"></script></body></html>';

const bodyText =
  '<!doctype html><html><head><title>Dashboard</title></head>'
  + '<body><div id="app"><p>Fresh bread every morning.</p></div></body></html>';

const withMain =
  '<!doctype html><html><head><title>Dashboard</title></head>'
  + '<body><main><p>In main.</p></main><p>Outside main.</p></body></html>';

const hiddenOnly =
  '<!doctype html><html><head><title>Dashboard</title></head>'
  + '<body><noscript>Enable JavaScript</noscript><style>.a{color:red}</style></body></html>';

describe("page text extraction", () => {
  it("does not count a title as page text when there is no <main>", () => {
    expect(htmlToText(titleOnly)).toBe("");
    expect(analyzeHtml("/dashboard", titleOnly)).toMatchObject({ words: 0, content: "empty" });
  });

  it("counts body text and not the title when there is no <main>", () => {
    expect(htmlToText(bodyText)).toBe("Fresh bread every morning.");
    expect(analyzeHtml("/", bodyText)).toMatchObject({ words: 4, content: "content" });
  });

  it("keeps using the <main> subtree when there is one", () => {
    expect(htmlToText(withMain)).toBe("In main.");
  });

  it("counts nothing from <noscript> or <style>", () => {
    expect(htmlToText(hiddenOnly)).toBe("");
    expect(analyzeHtml("/dashboard", hiddenOnly)).toMatchObject({ words: 0, content: "empty" });
  });

  it("leaves a title-only page out of llms-full.txt", () => {
    const text = buildLlmsFullTxt({
      name: "Bakery",
      siteUrl: "https://example.com",
      pages: [
        { path: "/", text: htmlToText(bodyText) },
        { path: "/dashboard", text: htmlToText(titleOnly) },
      ],
    });
    expect(text).toContain("## /");
    expect(text).toContain("Fresh bread every morning.");
    expect(text).not.toContain("## /dashboard");
  });
});
