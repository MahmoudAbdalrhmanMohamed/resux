import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Regression: a page whose mount handler writes a global state key it declares re-enters its own setup.
//
// A scope's record reaches scopeCache only after createScope returns, and createScope is where the mount callbacks
// run (part-03 `await Promise.allSettled(mountedCallbacks...)`). So for the whole of setup and mount the scope is
// uncached. A global-state write during that window queues queueGlobalStateRefresh, whose refresh resumes any scope
// that declares the changed key and is not in scopeCache - the mounting scope itself - so setup runs again, mounts
// again, writes again. Nothing in the store is involved: one page, one key, one write from onMounted.

const setup = `
  globalThis.__rxSetups = 0;
  const page = createClientComponent({
    id: "m1", name: "Page", handlers: [],
    template: [{ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "n" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxSetups++;
      const probe = ctx.useGlobalState("probe", () => 0);
      ctx.onMounted(() => { if (globalThis.__rxSetups <= 8) probe.value = 7; });
      return { probe };
    }
  });
  globalThis.importComponent = async () => page;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} } },
    modules: { m1: "/m1.mjs" },
    globalState: { probe: 0 }
  };
  document.body.innerHTML = '<span data-rx-page data-rx-resume-at-load="true"><span id="n"><span data-rx-text="s1:b0">0</span></span></span>';
  const settle = () => new Promise((r) => setTimeout(r, 120));
`;

describe("client runtime: a mount-time global-state write must not re-run setup", () => {
  it("sets up the page scope once", async () => {
    const results = await runClientEngineProbe(`${setup}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await settle();
      t("page scope set up once", globalThis.__rxSetups === 1, "setups=" + globalThis.__rxSetups);
      const shown = document.querySelector("#n").textContent;
      t("the deferred write is on the page", shown === "7", "shown=" + shown);
    `);
    expectAllPass(results);
  });
});
