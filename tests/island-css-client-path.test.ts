import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A full page load gets an island's stylesheet from the head link. A client-side navigation swaps only the body, so the
// island loader has to link it itself. That path only runs in a browser, and it is where this bug class lives: the
// stylesheet has to be linked before the island's content is mounted, and a full load must not end up with two links.
describe("Vue island stylesheet on the client path", () => {
  it("links the stylesheet before the island mounts, once, and tolerates a link the page already has", async () => {
    const results = await runClientEngineProbe(`
      const links = () => Array.from(document.head.querySelectorAll('link[data-rx-vue-island-css="Styled"]'));
      globalThis.__RESUX__ = {
        vueIslands: { Styled: "/__resux/assets/Styled.js" },
        vueIslandCss: { Styled: ["/__resux/assets/Styled-abc.css"] },
      };
      const host = document.createElement("div");
      host.setAttribute("data-rx-vue-island", "Styled");
      document.body.appendChild(host);

      // Two instances of the same island mounting at once, which is the race a href comparison would lose.
      const first = mountVueIslandElement(host, globalThis.__RESUX__.vueIslands).catch(() => null);
      const second = mountVueIslandElement(host, globalThis.__RESUX__.vueIslands).catch(() => null);

      t("the stylesheet is linked on the client path", links().length > 0, links().map((link) => link.getAttribute("href")).join(","));
      t("it is linked before the island mounts", host.getAttribute("data-rx-vue-status") === "loading", String(host.getAttribute("data-rx-vue-status")));
      t("two concurrent mounts make one link", links().length === 1, String(links().length));
      t("the link names the island", links()[0] && links()[0].getAttribute("data-rx-vue-island-css") === "Styled", links()[0] && links()[0].getAttribute("data-rx-vue-island-css"));

      await Promise.all([first, second]);

      // A page that already has the link in its head, which is every full page load.
      document.head.innerHTML = '<link rel="stylesheet" data-rx-vue-island-css="Styled" href="/__resux/assets/Styled-abc.css">';
      const second_host = document.createElement("div");
      second_host.setAttribute("data-rx-vue-island", "Styled");
      document.body.appendChild(second_host);
      await mountVueIslandElement(second_host, globalThis.__RESUX__.vueIslands).catch(() => null);
      t("a full load keeps one link, not two", links().length === 1, String(links().length));

      // The head link may carry an absolute URL while the payload carries a root-relative one: match on the resolved
      // URL, not the raw href string.
      document.head.innerHTML = '<link rel="stylesheet" href="http://localhost/__resux/assets/Styled-abc.css">';
      const absolute_host = document.createElement("div");
      absolute_host.setAttribute("data-rx-vue-island", "Styled");
      document.body.appendChild(absolute_host);
      await mountVueIslandElement(absolute_host, globalThis.__RESUX__.vueIslands).catch(() => null);
      t("an absolute head link is reused, not duplicated", links().length === 0 && document.head.querySelectorAll('link[rel="stylesheet"]').length === 1, String(document.head.querySelectorAll('link[rel="stylesheet"]').length));

      // A stylesheet that never settles must still let the island mount.
      document.head.innerHTML = "";
      const failing = document.createElement("div");
      failing.setAttribute("data-rx-vue-island", "Styled");
      document.body.appendChild(failing);
      const pending = mountVueIslandElement(failing, globalThis.__RESUX__.vueIslands).catch(() => null);
      const link = links()[0];
      if (link) link.dispatchEvent(new Event("error"));
      await pending;
      t("an errored stylesheet does not block the mount", failing.getAttribute("data-rx-vue-status") !== "loading", String(failing.getAttribute("data-rx-vue-status")));
    `);
    expectAllPass(results);
  }, 30_000);
});
