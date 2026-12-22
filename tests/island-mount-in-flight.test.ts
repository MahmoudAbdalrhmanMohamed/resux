import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A second request to mount an island that is already mounting used to return at once with nothing done, so a caller
// that asked twice went on to use an island that was still loading. That is how a replayed interaction ends up pressing
// markup Vue has not reached yet. The request now returns the mount in flight, so awaiting it means the mount has
// settled - mounted, or failed with the island marked as such - and never "still loading".
//
// The module path here does not resolve, which is deliberate: what this pins is the ordering of the promise, not the
// mount. The browser check (scripts/test-early-interaction.mjs) covers the successful mount and the replayed press.
describe("a second mount request for an island already mounting", () => {
  it("resolves once the mount has settled, not before it", async () => {
    const results = await runClientEngineProbe(`
      globalThis.__RESUX__ = { vueIslands: { Twice: "/__resux/assets/Twice.js" } };
      const host = document.createElement("div");
      host.setAttribute("data-rx-vue-island", "Twice");
      document.body.appendChild(host);

      const first = mountVueIslandElement(host, globalThis.__RESUX__.vueIslands).catch(() => null);
      const second = mountVueIslandElement(host, globalThis.__RESUX__.vueIslands).catch(() => null);
      t("the first request starts the mount", host.getAttribute("data-rx-vue-status") === "loading", String(host.getAttribute("data-rx-vue-status")));

      await second;
      const settled = host.getAttribute("data-rx-vue-status");
      t("awaiting the second request waits for the mount to settle", settled !== "loading", String(settled));
      t("the mount attempt finished, not the second request alone", host.hasAttribute("data-rx-vue-error") || settled === "mounted", String(host.getAttribute("data-rx-vue-error")));

      await first;
      t("the first request settles as well", host.getAttribute("data-rx-vue-status") !== "loading", String(host.getAttribute("data-rx-vue-status")));
    `);
    expectAllPass(results);
  }, 30_000);
});
