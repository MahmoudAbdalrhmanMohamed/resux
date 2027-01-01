import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";

// A vector source is served as it is. The image endpoint can only hand back raster bytes, so the server keeps an SVG
// out of it (isVectorImageSource + renderResuxImg). The client had no such branch: the same node rendered a working
// SVG on first paint and a URL through the image endpoint as soon as the browser rendered it, which either 404s or
// hands back a rasterised copy at one fixed size.

function extractFunction(source: string, name: string): string {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing function " + name);
  let depth = 0;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error("unbalanced function " + name);
}

const source = getClientRuntimeSource();

const isClientVectorImageSource = new Function(
  extractFunction(source, "isClientVectorImageSource") + "\nreturn isClientVectorImageSource;"
)() as (src: unknown) => boolean;

type BuilderCall = { src: string; options: Record<string, unknown> };

function buildRenderer() {
  const calls: BuilderCall[] = [];
  const renderClientResuxImg = new Function(
    "resolveClientImageRenderInput",
    "getClientResuxApp",
    "createClientImageBuilder",
    "buildClientImageSrcset",
    "renderClientResuxImgTag",
    extractFunction(source, "isClientVectorImageSource") + "\n" +
    extractFunction(source, "renderClientResuxImg") + "\nreturn renderClientResuxImg;"
  )(
    (node: { src: string; format?: string }) => ({ ...node }),
    () => ({ route: { path: "/" }, $config: { public: {} } }),
    () => (src: string, options: Record<string, unknown>) => {
      calls.push({ src, options });
      return "/__resux/image?src=" + encodeURIComponent(src);
    },
    () => "srcset",
    (input: { src: string }, src: string, srcset: string | undefined) =>
      '<img src="' + src + '"' + (srcset ? ' srcset="' + srcset + '"' : "") + ">"
  ) as (node: unknown, scope: unknown, locals: unknown, styleScopeId: unknown, scopeId: string) => string;
  return { renderClientResuxImg, calls };
}

describe("client: a vector image source stays out of the image endpoint", () => {
  it("recognises a vector source the way the server does", () => {
    for (const src of ["/logo.svg", "/logo.SVG", "/img/logo.svg?v=2", "/img/logo.svg#icon", "data:image/svg+xml;base64,AA"]) {
      expect(isClientVectorImageSource(src), src + " should be a vector").toBe(true);
    }
    for (const src of ["/photo.png", "/a.webp", "", "   ", null, undefined, "/logo.svg.png", "/logo.svgx"]) {
      expect(isClientVectorImageSource(src), String(src) + " should not be a vector").toBe(false);
    }
  });

  it("serves an SVG source as it is, without asking the builder for a URL", () => {
    const { renderClientResuxImg, calls } = buildRenderer();
    const html = renderClientResuxImg({ src: "/logo.svg" }, {}, {}, undefined, "s1");
    expect(calls, "the image builder must not see a vector source").toEqual([]);
    expect(html).toBe('<img src="/logo.svg">');
  });

  it("keeps the width and the srcset off a vector, as the server does", () => {
    const { renderClientResuxImg, calls } = buildRenderer();
    const html = renderClientResuxImg({ src: "/logo.svg", width: 64 }, {}, {}, undefined, "s1");
    expect(calls).toEqual([]);
    expect(html).not.toContain("srcset");
  });

  it("still builds a URL for a raster source", () => {
    const { renderClientResuxImg, calls } = buildRenderer();
    const html = renderClientResuxImg({ src: "/photo.png", width: 64 }, {}, {}, undefined, "s1");
    expect(calls.map((call) => call.src)).toEqual(["/photo.png"]);
    expect(html).toContain("/__resux/image?src=%2Fphoto.png");
    expect(html).toContain('srcset="srcset"');
  });

  it("builds a URL for a vector source when a format is asked for, because the endpoint has to do the work", () => {
    const { renderClientResuxImg, calls } = buildRenderer();
    const html = renderClientResuxImg({ src: "/logo.svg", format: "png" }, {}, {}, undefined, "s1");
    expect(calls.map((call) => call.src)).toEqual(["/logo.svg"]);
    expect(html).toContain("/__resux/image?src=%2Flogo.svg");
  });
});
