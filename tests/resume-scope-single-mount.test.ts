import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// Two triggers for the same scope can overlap: resume-at-load starts mounting every scope on the page while the
// reader can click, and a second click can land before the first resume finished. Both must join one mount, or the
// scope is created twice and the cache keeps whichever record finished last.

const probe = `
  globalThis.__mounts = 0;
  globalThis.__records = [];
  const component = {
    createScope: async function (serialized) {
      globalThis.__mounts = globalThis.__mounts + 1;
      await new Promise(function (resolve) { setTimeout(resolve, 15); });
      const record = { id: serialized.id, runs: 0 };
      globalThis.__records.push(record);
      return record;
    },
    run: function (record) { record.runs = record.runs + 1; return []; },
    serialize: function (record) { return { props: {}, state: { runs: record.runs } }; }
  };
  globalThis.importComponent = async function () { return component; };
  globalThis.__RESUX__ = {
    route: { path: "/" },
    modules: { m1: "/m1.mjs" },
    scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} } }
  };
  document.body.innerHTML = '<button id="c" data-rx-on-click="s1:m1:inc">go</button>';
  const click = function () {
    return handleDelegatedEvent("click", { target: document.getElementById("c"), preventDefault: function () {}, stopPropagation: function () {} });
  };
  await Promise.all([click(), click()]);
  t("mounts the scope once for two overlapping clicks", globalThis.__mounts === 1, "createScope ran " + globalThis.__mounts + " times");
  t("both clicks run against the one mounted record", globalThis.__records.length === 1 && globalThis.__records[0].runs === 2, JSON.stringify(globalThis.__records.map(function (r) { return r.runs; })));
  await click();
  t("a later click reuses the mounted scope", globalThis.__mounts === 1 && globalThis.__records[0].runs === 3, "createScope ran " + globalThis.__mounts + " times, runs " + globalThis.__records[0].runs);
`;

describe("a scope that is still resuming is mounted once", () => {
  it("joins an in-flight resume instead of starting a second mount", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(3);
  });
});
