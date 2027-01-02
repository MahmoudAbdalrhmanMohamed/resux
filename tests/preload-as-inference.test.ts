import { describe, expect, it } from "vitest";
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
