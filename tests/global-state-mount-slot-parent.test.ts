import { describe, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Regression: the same re-entry through the slot path.
//
// A server-rendered child that carries slots asks its parent to render them, and prepareSlotProviders (part-03) is
// where the parent's record is first created when the parent has not resumed yet. That createScope runs the
// parent's setup and mount callbacks, so a parent whose setup writes a global state key it declares is uncached and
// mounting at the same moment - exactly the window the page-scope fix marks. Without the mark the queued refresh
// resumes the parent a second time and its setup runs twice.

const setup = `
  globalThis.__rxParentSetups = 0;
  const parent = createClientComponent({
    id: "mp", name: "Parent", handlers: [],
    template: [{ type: "element", tag: "section", attrs: [{ kind: "static", name: "id", value: "p" }], events: [],
      children: [{ type: "interpolation", expression: "probe.value", bindingId: "b0" }] }],
    async script(ctx) {
      globalThis.__rxParentSetups++;
      const probe = ctx.useGlobalState("probe", () => 0);
      ctx.onMounted(() => { if (globalThis.__rxParentSetups <= 8) probe.value = probe.value + 1; });
      return { probe };
    }
  });
  globalThis.importComponent = async () => parent;
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: {
      p1: { id: "p1", moduleId: "mp", props: {}, state: {}, globalStateKeys: ["probe"], asyncData: {} },
      c1: { id: "c1", moduleId: "mc", props: {}, state: {}, globalStateKeys: [], asyncData: {},
            slots: { default: { ref: "p1:mp:s0", locals: {} } } }
    },
    modules: { mp: "/mp.mjs", mc: "/mc.mjs" },
    globalState: { probe: 0 }
  };
  document.body.innerHTML = '<section id="p"></section>';
  const settle = () => new Promise((r) => setTimeout(r, 120));
`;

describe("client runtime: a slot parent's mount-time global-state write must not re-run its setup", () => {
  it("sets the parent scope up once", async () => {
    const results = await runClientEngineProbe(`${setup}
      await prepareSlotProviders("c1");
      await settle();
      t("parent scope set up once", globalThis.__rxParentSetups === 1, "parentSetups=" + globalThis.__rxParentSetups);
    `);
    expectAllPass(results);
  });
});
