import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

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
  const gate = new Promise(function (resolve) { release = resolve; });
  const stale = {
    createScope: async function (serialized) { await gate; return { id: serialized.id, emitQueue: [] }; },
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
`;

describe("a client child mount that outlives its payload", () => {
  it("leaves the new page owning its own scope", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(4);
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
