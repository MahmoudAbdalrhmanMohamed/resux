import { describe, expect, it } from "vitest";
import fontsModule from "../src/fonts/index.js";
import { createMockResux } from "./helpers/fonts-fixtures.js";

// Preloading a face puts it on the critical path. An italic file is only fetched by the browser when
// italic text actually renders, so preloading it by default spends that budget on a file most pages
// never use. An explicit preload on the face still wins.
describe("fonts module: italic faces and preload", () => {
  const family = (italicPreload?: boolean) => ({
    families: [
      {
        name: "Ideal Sans",
        provider: "local" as const,
        strategy: "preload" as const,
        faces: [
          { src: "/fonts/ideal-regular.woff2", weight: 400 },
          { src: "/fonts/ideal-italic.woff2", weight: 400, style: "italic" as const, ...(italicPreload === undefined ? {} : { preload: italicPreload }) }
        ]
      }
    ]
  });

  it("does not preload an italic face unless the face asks for it", () => {
    const { headList, resux } = createMockResux();
    fontsModule.setup(family(), resux as any);

    const links = headList[0].link!;
    expect(links).toContainEqual({
      rel: "preload",
      as: "font",
      href: "/fonts/ideal-regular.woff2",
      crossorigin: "",
      type: "font/woff2"
    });
    expect(links.some((link) => link.href === "/fonts/ideal-italic.woff2")).toBe(false);

    // The face is still declared, so italic text renders from the local file once the browser asks for it.
    const css = headList[0].style?.[0]?.children ?? "";
    expect(css).toContain('url("/fonts/ideal-italic.woff2") format("woff2")');
    expect(css).toContain("font-style: italic");
  });

  it("preloads an italic face that sets preload: true", () => {
    const { headList, resux } = createMockResux();
    fontsModule.setup(family(true), resux as any);

    expect(headList[0].link!).toContainEqual({
      rel: "preload",
      as: "font",
      href: "/fonts/ideal-italic.woff2",
      crossorigin: "",
      type: "font/woff2"
    });
  });
});
