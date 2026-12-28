import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

// The image provider name is read twice: by the server when it builds the URL it renders, and by the client when it
// rebuilds the same URL after hydration. The client lowercases the name before its lookup; the server looked the raw
// name up in imageConfig.providers, so `providers: { cdn }` with `provider: "CDN"` took the provider branch in the
// browser and the framework endpoint on the server. The page was served with one URL and rewritten to another once the
// runtime registered - a server/client disagreement that shows as a hydration rewrite.
//
// Found on 28 Dec 2026 by the surface audit, proved on a real build and a real server.

const providers = {
  cdn: { baseURL: "https://img.example.com/{src}?w={width}&q={quality}&f={format}" },
};

async function renderProvider(provider: string | undefined, configuredProvider?: string) {
  const page = defineComponent({
    id: "m-image-provider-case",
    name: "ImageProviderCasePage",
    file: "ImageProviderCasePage.vue",
    handlers: [],
    async script(ctx) {
      const buildImage = ctx.useResuxImage();
      return { url: buildImage("/hero.jpg", { provider, width: 640 }) };
    },
    template: [{ type: "interpolation", expression: "url", bindingId: "b0" }],
  });
  const result = await renderApp({
    page,
    route: { path: "/gallery", params: {}, query: {} },
    runtimeConfig: {
      public: { image: { quality: 78, format: "webp", providers, ...(configuredProvider ? { provider: configuredProvider } : {}) } },
    },
  });
  return result.html;
}

describe("the image provider name is read the same way on both sides", () => {
  it("takes the configured provider for an uppercase spelling of its key", async () => {
    // The client lowercases, so it answers the cdn URL for this input. The server has to answer the same one.
    expect(await renderProvider("CDN")).toContain("https://img.example.com/%2Fhero.jpg?w=640&amp;q=78&amp;f=webp");
    expect(await renderProvider("cdn")).toContain("https://img.example.com/%2Fhero.jpg?w=640&amp;q=78&amp;f=webp");
  });

  it("falls through an empty name to the configured provider, as the client does", async () => {
    // `??` kept the empty string and matched no provider, so the server used the framework endpoint where the client's
    // `||` fell through to the configured provider. Alignment, not a fix: an unknown provider lands on the framework
    // endpoint either way, and this only shows when image.provider is set.
    expect(await renderProvider("", "cdn")).toContain("https://img.example.com/%2Fhero.jpg?w=640&amp;q=78&amp;f=webp");
    expect(await renderProvider(undefined, "cdn")).toContain("https://img.example.com/%2Fhero.jpg?w=640&amp;q=78&amp;f=webp");
  });

  it("still uses the framework endpoint for a name nothing configures", async () => {
    expect(await renderProvider("nowhere")).toContain("/__resux/image?");
  });
});
