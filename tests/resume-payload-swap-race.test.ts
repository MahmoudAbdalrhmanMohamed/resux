import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// This probe runs the client runtime the tests import straight from src/runtime/client-source, so a mutation there takes
// effect without a build. That is not true of anything that reads dist: those tests need npm run build first, and a
// stale dist makes a fix look either present or absent.
//
// A client child mounts asynchronously: the payload is captured, the component module is imported, the scope is
// created. A navigation can swap `globalThis.__RESUX__` while that is in flight, and when the layout is preserved the
// placeholder node survives the swap, so `placeholder.isConnected` is still true when the old mount resumes. The old
// mount then finishes against the new page: it injects the previous component's html into it and records its scope,
// which is a cross-page leak rather than a rendering nit.

const probe = `
  const pageA = { route: { path: "/a" }, modules: { m1: "/m1.mjs" }, scopes: {}, componentIds: { Stale: "m1" } };
  const pageB = { route: { path: "/b" }, modules: { m2: "/m2.mjs" }, scopes: {}, componentIds: { Stale: "m2" } };
  globalThis.__RESUX__ = pageA;
  document.body.innerHTML = renderClientChildPlaceholder({ tag: "Stale", attrs: [], children: [] }, "m1", {}, {}, "", "s1", "m1");
  const placeholder = document.querySelector("[data-rx-child]");

  let release;
  let staleScopeCalls = 0;
  const gate = new Promise(function (resolve) { release = resolve; });
  const stale = {
    // createScope registers the scope on whatever payload is current when it runs, as the real one does. That is what
    // makes the check after importComponent observable: without it the old mount creates a scope on the new page and
    // the second check can only stop the html, not the orphan record.
    createScope: async function (serialized) {
      staleScopeCalls += 1;
      const record = { id: serialized.id, moduleId: serialized.moduleId };
      globalThis.__RESUX__.scopes[serialized.id] = record;
      await gate;
      return { id: serialized.id, emitQueue: [] };
    },
    renderHtml: function () { return '<b class="stale-child">stale</b>'; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  const fresh = {
    createScope: async function (serialized) { return { id: serialized.id, emitQueue: [] }; },
    renderHtml: function () { return '<b class="fresh-child">fresh</b>'; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  globalThis.importComponent = async function (moduleId) { return moduleId === "m2" ? fresh : stale; };

  const inFlight = mountClientChildren(document);

  // The swap. A preserved layout keeps the placeholder node, so the new page still has it in the document.
  globalThis.__RESUX__ = pageB;
  document.body.innerHTML = "";
  document.body.appendChild(placeholder);
  release();
  await inFlight;

  t("a mount that outlived its payload does not inject the old component into the new page",
    document.querySelector(".stale-child") === null, document.body.innerHTML);

  // What a real navigation runs after the swap, and what a re-queued placeholder needs in order to mount at all.
  await mountClientChildren(document);
  t("the new page mounts the placeholder it kept with its own component",
    document.querySelector(".fresh-child") !== null, document.body.innerHTML);
  const mounted = Object.keys(pageB.scopes);
  t("the new page's payload owns the mounted scope",
    mounted.length === 1 && pageB.scopes[mounted[0]].moduleId === "m2", JSON.stringify(pageB.scopes));
  t("the old payload owns nothing that mounted",
    Object.keys(pageA.scopes).length === 0, JSON.stringify(pageA.scopes));
  // The check after importComponent is what this pins: it stops the stale mount before createScope runs at all. The
  // final scope map cannot show it, because the placeholder id is the same and the fresh mount overwrites the record,
  // so the evidence is the call count rather than the end state.
  t("the stale mount never created a scope on the new payload", staleScopeCalls === 0, String(staleScopeCalls));
`;


// The fixture above swaps the payload before the mount resumes, so the check right after importComponent is the one that
// fires. The check after createScope is a separate guard: it is what stops a mount whose payload was swapped while the
// scope was being created, which is a longer window than the import. This case holds the mount inside createScope until
// the swap has happened, so dropping either check on its own now fails.
const createScopeProbe = `
  const pageA = { route: { path: "/a" }, modules: { m1: "/m1.mjs" }, scopes: {}, componentIds: { Stale: "m1" } };
  const pageB = { route: { path: "/b" }, modules: { m2: "/m2.mjs" }, scopes: {}, componentIds: { Stale: "m2" } };
  globalThis.__RESUX__ = pageA;
  document.body.innerHTML = renderClientChildPlaceholder({ tag: "Stale", attrs: [], children: [] }, "m1", {}, {}, "", "s1", "m1");
  const placeholder = document.querySelector("[data-rx-child]");

  let release;
  let scopeStarted;
  const gate = new Promise(function (resolve) { release = resolve; });
  const entered = new Promise(function (resolve) { scopeStarted = resolve; });
  let createScopeCalls = 0;
  const stale = {
    createScope: async function (serialized) {
      createScopeCalls += 1;
      scopeStarted();
      await gate;
      return { id: serialized.id, emitQueue: [] };
    },
    renderHtml: function () { return '<b class="stale-child">stale</b>'; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  const fresh = {
    createScope: async function (serialized) { return { id: serialized.id, emitQueue: [] }; },
    renderHtml: function () { return '<b class="fresh-child">fresh</b>'; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  globalThis.importComponent = async function (moduleId) { return moduleId === "m2" ? fresh : stale; };

  const inFlight = mountClientChildren(document);

  // The import has finished and the first check has passed; the mount is now inside createScope. Only then does the
  // navigation swap the payload, so the second check is the one that has to notice.
  await entered;
  t("the mount is inside createScope when the payload is swapped", createScopeCalls === 1, String(createScopeCalls));

  globalThis.__RESUX__ = pageB;
  document.body.innerHTML = "";
  document.body.appendChild(placeholder);
  release();
  await inFlight;

  t("a mount whose scope was created after the swap does not inject the old component",
    document.querySelector(".stale-child") === null, document.body.innerHTML);

  await mountClientChildren(document);
  t("the new page still mounts the placeholder with its own component",
    document.querySelector(".fresh-child") !== null, document.body.innerHTML);
  const mounted = Object.keys(pageB.scopes);
  t("the new payload owns the scope that mounted", mounted.length === 1 && pageB.scopes[mounted[0]].moduleId === "m2", JSON.stringify(pageB.scopes));
  t("the swapped-away payload owns nothing", Object.keys(pageA.scopes).length === 0, JSON.stringify(pageA.scopes));
`;

describe("a client child mount that outlives its payload", () => {
  it("leaves the new page owning its own scope", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(5);
  });

  it("does not inject a component whose scope was created after the payload was swapped", async () => {
    const results = await runClientEngineProbe(createScopeProbe);
    expectAllPass(results);
    expect(results.length).toBe(5);
  });
});

// The other half of the same rule: when the new page's component map has no entry for the tag, the new page does not
// want that child. Mounting the old page's component there would be the leak itself, so the placeholder stays empty.
const orphanProbe = `
  const pageA = { route: { path: "/a" }, modules: { m1: "/m1.mjs" }, scopes: {}, componentIds: { Gone: "m1" } };
  const pageB = { route: { path: "/b" }, modules: {}, scopes: {}, componentIds: {} };
  globalThis.__RESUX__ = pageA;
  document.body.innerHTML = renderClientChildPlaceholder({ tag: "Gone", attrs: [], children: [] }, "m1", {}, {}, "", "s1", "m1");
  const placeholder = document.querySelector("[data-rx-child]");

  let release;
  const gate = new Promise(function (resolve) { release = resolve; });
  const stale = {
    createScope: async function (serialized) { await gate; return { id: serialized.id, emitQueue: [] }; },
    renderHtml: function () { return '<b class="stale-child">stale</b>'; },
    serialize: function () { return { props: {}, state: {} }; }
  };
  globalThis.importComponent = async function () { return stale; };

  const inFlight = mountClientChildren(document);
  globalThis.__RESUX__ = pageB;
  document.body.innerHTML = "";
  document.body.appendChild(placeholder);
  release();
  await inFlight;
  await mountClientChildren(document);

  t("a tag the new page does not have mounts nothing",
    document.querySelector(".stale-child") === null && document.querySelector(".fresh-child") === null,
    document.body.innerHTML);
  t("neither payload owns a scope the new page did not ask for",
    Object.keys(pageA.scopes).length === 0 && Object.keys(pageB.scopes).length === 0,
    JSON.stringify({ a: pageA.scopes, b: pageB.scopes }));
`;

describe("a client child whose tag the new page does not have", () => {
  it("leaves the placeholder empty instead of mounting the old page's component", async () => {
    const results = await runClientEngineProbe(orphanProbe);
    expectAllPass(results);
    expect(results.length).toBe(2);
  });
});
