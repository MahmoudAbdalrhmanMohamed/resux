import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The page that was on screen when an error was raised is gone: its scope records describe components that no longer
// exist. Left cached, the next page that reuses a scope id adopts the discarded page's state, which is why the error
// swap clears every record the new markup did not preserve.

const probe = `
  globalThis.__mounts = 0;
  globalThis.__disposed = [];
  globalThis.__records = [];
  const component = {
    createScope: async function (serialized) {
      globalThis.__mounts = globalThis.__mounts + 1;
      const record = {
        id: serialized.id,
        stateWatchers: [{ stop: function () { globalThis.__disposed.push(serialized.id); } }]
      };
      globalThis.__records.push(record);
      return record;
    },
    run: function () { return []; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  globalThis.importComponent = async function () { return component; };
  const scope = function () {
    return { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} };
  };
  globalThis.__RESUX__ = {
    route: { path: "/shop", params: {}, query: {} },
    modules: { m1: "/m1.mjs" },
    scopes: { s1: scope() },
    config: { public: {} }
  };
  document.body.innerHTML = '<div id="__resux"><button id="old" data-rx-on-click="s1:m1:go">shop</button></div>';
  globalThis.fetch = async function (input) {
    const url = String(input);
    if (url.indexOf("/__resux/error") === 0) {
      return new Response(JSON.stringify({
        html: '<button id="new" data-rx-on-click="s1:m1:go">try again</button>',
        head: {},
        statusCode: 500,
        payload: {
          route: { path: "/500", params: {}, query: {} },
          modules: { m1: "/m1.mjs" },
          scopes: { s1: scope() },
          config: { public: {} }
        }
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };

  await handleDelegatedEvent("click", { target: document.getElementById("old"), preventDefault: function () {}, stopPropagation: function () {} });
  t("the page on screen mounted its scope", globalThis.__mounts === 1, "createScope ran " + globalThis.__mounts + " times");

  try { showError({ statusCode: 500, message: "The kiln stopped mid-fire." }); } catch (error) {}
  await new Promise(function (resolve) { setTimeout(resolve, 50); });

  t("the error page is on screen", !!document.getElementById("new"), document.body.innerHTML);
  t("the departed page's scope record is disposed", globalThis.__records[0] && globalThis.__records[0].disposed === true, "disposed flags: " + globalThis.__records.map(function (r) { return String(r.disposed); }).join(","));
  t("its state watchers are stopped", globalThis.__disposed.indexOf("s1") !== -1, "stopped: " + globalThis.__disposed.join(","));

  await handleDelegatedEvent("click", { target: document.getElementById("new"), preventDefault: function () {}, stopPropagation: function () {} });
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  t("the error page mounts its own record for the same scope id, not the departed page's cached one", globalThis.__mounts === 2, "createScope ran " + globalThis.__mounts + " times");
`;

describe("an error swap on a live page", () => {
  it("clears the departed page's scope records", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(5);
  });
});
