import { afterAll, beforeAll, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

let fixture: MediaEndpointFixture;
let head = "";

/** The head as the browser sees it: the noscript fallback is a separate, correct thing and is not a blocking link. */
function linksOutsideNoscript(): string[] {
  const withoutNoscript = head.replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/g, "");
  return [...withoutNoscript.matchAll(/<link[^>]*>/g)].map((match) => match[0]);
}

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "fonts-family-variable",
    {
      "resux.config.ts": `export default { modules: [["resuxjs/fonts", { families: [
        { name: "Inter", weights: ["regular", "bold"], fallbacks: ["Arial"], variable: "--font-inter", strategy: "eager" },
        { name: "Roboto", weights: ["regular"], strategy: "lazy" }
      ] }]] };`,
    },
    { page: "<template><main><h1>fonts</h1></main></template>" },
  );
  const html = await (await fetch(`${fixture.base}/`)).text();
  head = html.slice(0, html.indexOf("</head>"));
});

afterAll(async () => {
  await fixture.close();
});

it("emits the root rule for a google family's variable", () => {
  expect(head).toContain("--font-inter:");
  expect(head).toContain('"Inter fallback: Arial"');
});

it("emits no variable rule for a family that did not ask for one", () => {
  expect(head).not.toContain("--font-roboto");
});

it("links an eager family once", () => {
  const interLinks = linksOutsideNoscript().filter((link) => link.includes("family=Inter"));
  expect(interLinks).toHaveLength(1);
  expect(interLinks[0]).toContain('rel="stylesheet"');
});

it("defers a lazy family instead of blocking on it", () => {
  const robotoLinks = linksOutsideNoscript().filter((link) => link.includes("family=Roboto"));
  const blocking = robotoLinks.filter((link) => link.includes('rel="stylesheet"') && !link.includes('media="print"'));
  expect(blocking).toEqual([]);
  expect(robotoLinks.filter((link) => link.includes('rel="preload" as="style"'))).toHaveLength(1);
  expect(robotoLinks.filter((link) => link.includes('data-resux-font-lazy="true"'))).toHaveLength(1);
});

it("keeps a noscript stylesheet so a page without javascript still gets the font", () => {
  expect(head).toMatch(/<noscript[^>]*>[\s\S]*family=Roboto[\s\S]*<\/noscript>/);
});
