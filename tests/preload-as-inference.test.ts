import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, renderDocument } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// `as` decides the request destination, the Accept header and the priority of a preload, and Chrome warns when the
// preloaded resource's destination disagrees with the element that later claims it. An Ogg audio file used to be
// classified as video because the video extension list carried "ogg" and ran first, so neither a bare "/a.ogg" nor
// type="audio/ogg" ever reached the audio branch.
describe("a preload's inferred as", () => {
  it("classifies Ogg as audio, and keeps the rest of the matrix", async () => {
    const results = await runClientEngineProbe(`
      const as = (link) => normalizeClientPreloadAs("", link);
      t("bare .ogg is audio", as({ href: "/a.ogg" }) === "audio", as({ href: "/a.ogg" }));
      t("type audio/ogg is audio", as({ href: "/x", type: "audio/ogg" }) === "audio", as({ href: "/x", type: "audio/ogg" }));
      t("type video/ogg is still video", as({ href: "/x", type: "video/ogg" }) === "video", as({ href: "/x", type: "video/ogg" }));
      t(".mp4 is video", as({ href: "/a.mp4" }) === "video", as({ href: "/a.mp4" }));
      t(".oga is audio", as({ href: "/a.oga" }) === "audio", as({ href: "/a.oga" }));
      t("an explicit as wins", normalizeClientPreloadAs("font", { href: "/a.ogg" }) === "font", "");
      t("an explicit as wins over a type too", normalizeClientPreloadAs("image", { href: "/a.mp4", type: "video/mp4" }) === "image", "");
    `);
    expectAllPass(results);
  });
});

// The resolver exists twice - once in the server source, once inside the client-emitted String.raw part - and the two
// cannot share code. They have drifted once (the server kept ogg in the video list after the client moved it), so the
// parity is asserted through what each side actually produces rather than through a shared function: the server's `as` is
// read off the rendered document, the client's off the same link through the reconciliation path, and the two lists must
// be identical.
describe("the server and client copies of the preload-as resolver agree", () => {
  it("writes the same as on the page the server renders as the client reconciles to", async () => {
    const links = [
      { href: "/a.ogg" },
      { href: "/typed-ogg", type: "audio/ogg" },
      { href: "/typed-video-ogg", type: "video/ogg" },
      { href: "/a.oga" },
      { href: "/a.mp4" },
      { href: "/a.webm" },
      { href: "/audio-mpeg", type: "audio/mpeg" },
      { href: "/a.avif" },
      { href: "/a.woff2" },
      { href: "/app.css" },
      { href: "/app.mjs" },
    ];
    const page = defineComponent({
      id: "m-preload-parity",
      name: "PreloadParityPage",
      file: "PreloadParityPage.vue",
      handlers: [],
      async script() {
        return {};
      },
      template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "text", value: "Head" }] }],
    });
    const result = await renderApp({
      page,
      route: { path: "/", params: {}, query: {} },
      appHead: { link: links.map((link) => ({ rel: "preload", ...link })) },
    });
    const html = renderDocument(result);
    const tags = html.split("<link").slice(1).map((chunk) => chunk.slice(0, chunk.indexOf(">")));
    const asByHref = new Map<string, string>();
    for (const tag of tags) {
      const href = /href="([^"]+)"/.exec(tag)?.[1];
      const as = /as="([^"]+)"/.exec(tag)?.[1];
      if (href) asByHref.set(href, as ?? "(none)");
    }
    const serverRows = links.map((link) => asByHref.get(link.href) ?? "(missing)");

    const probe = await runClientEngineProbe(`
      const links = ${JSON.stringify(links)};
      const rows = links.map((link) => normalizeClientPreloadAs("", link) || "(none)");
      t("client rows", true, JSON.stringify(rows));
    `);
    const clientRows = JSON.parse(probe[0].detail) as string[];

    expect(clientRows).toEqual(serverRows);
    // And the rows themselves, so a change that moves both copies the same wrong way still fails.
    expect(serverRows).toEqual(["audio", "audio", "video", "audio", "video", "video", "audio", "image", "font", "style", "script"]);
  });
});
