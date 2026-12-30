import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Regression: a mount that throws must not poison the scope.
//
// A scope is marked as mounting for the whole of its createScope so a global-state write from its own mount cannot
// create a second instance. That mark has to be cleared in a finally: if a mount throws and the mark survives, every
// later global-state refresh for that scope is parked for the life of the page - silently, with no error, and worse
// than the repeated mount it was added to stop.
//
// The first setup throws, the resume-at-load path logs and moves on, and then a write to a key the scope declares
// must still resume it and land on the page.

const setup = `
  globalThis.__rxSetups = 0;
  const page = createClientComponent({
    id: "m1", name: "Page", handlers: [],
    template: [{ type: "element", tag: "span", attrs: [{ kind: "static", name: "id", value: "n" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxSetups++;
      if (globalThis.__rxSetups === 1) throw new Error("setup boom");
      const probe = ctx.useGlobalState("probe", () => 0);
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
  const shown = () => document.querySelector("#n").textContent;
`;

describe("client runtime: a mount that throws leaves the scope resumable", () => {
  it("still refreshes the scope on a later global-state write", async () => {
    const results = await runClientEngineProbe(`${setup}
      globalThis.__RESUX_RESUME_PAGE_SCOPES__();
      await settle();
      t("first setup ran and threw", globalThis.__rxSetups === 1, "setups=" + globalThis.__rxSetups);
      const probe = useClientGlobalState("probe", () => 0);
      probe.value = 5;
      await settle();
      t("scope resumed after the failure", globalThis.__rxSetups === 2, "setups=" + globalThis.__rxSetups);
      t("refresh landed on the page", shown() === "5", "shown=" + shown());
    `);
    expectAllPass(results);
  });
});
