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

// The same scope, reached by two different triggers that do not go through resumeScope: the pending-asyncData resume
// that runs when the runtime module loads, and a click on a handler for the same scope. Only resumeScope joins an
// in-flight mount; a call site that creates the scope itself does not, so the page gets two records and the cache keeps
// whichever finished last - the reader's click then runs its handler against a record the cache no longer holds.
const pendingAsyncDataProbe = `
 globalThis.__mounts = 0;
 globalThis.__runs = 0;
 const component = {
 createScope: async function (serialized) {
 globalThis.__mounts = globalThis.__mounts + 1;
 await new Promise(function (resolve) { setTimeout(resolve, 15); });
 return { id: serialized.id, runs: 0, pendingCompletions: [] };
 },
 run: function (record) { globalThis.__runs = globalThis.__runs + 1; record.runs = record.runs + 1; return []; },
 render: function () { return []; },
 serialize: function (record) { return { props: {}, state: { runs: record.runs }, asyncData: {} }; }
 };
 globalThis.importComponent = async function () { return component; };
 globalThis.__RESUX__ = {
 route: { path: "/" },
 modules: { m1: "/m1.mjs" },
 scopes: { s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: { feed: { pending: true } } } }
 };
 document.body.innerHTML = '<div id="c" data-rx-on-click="s1:m1:go">go</div>';
 const click = function () {
 return handleDelegatedEvent("click", { target: document.getElementById("c"), preventDefault: function () {}, stopPropagation: function () {} });
 };
 await Promise.all([resumePendingAsyncData(), click()]);
 t("mounts the scope once when a click lands during the pending-asyncData resume", globalThis.__mounts === 1, "createScope ran " + globalThis.__mounts + " times");
 t("the click still runs its handler against that one record", globalThis.__runs === 1, "run ran " + globalThis.__runs + " times");
`;

describe("a scope reached by the pending-asyncData resume and a click at the same time", () => {
 it("mounts it once, and the click runs against that record", async () => {
 const results = await runClientEngineProbe(pendingAsyncDataProbe);
 expectAllPass(results);
 expect(results.length).toBe(2);
 });
});

// A child's props refresh creates the child's scope, and a reader can click that same child while the refresh is still
// importing. The refresh created the scope itself, so the click's resumeScope found the cache still empty and created a
// second record.
const childPropsProbe = `
 globalThis.__mounts = 0;
 globalThis.__runs = 0;
 const component = {
 createScope: async function (serialized) {
 globalThis.__mounts = globalThis.__mounts + 1;
 await new Promise(function (resolve) { setTimeout(resolve, 15); });
 return { id: serialized.id, runs: 0, props: {}, pendingCompletions: [] };
 },
 run: function (record) { globalThis.__runs = globalThis.__runs + 1; record.runs = record.runs + 1; return []; },
 render: function () { return []; },
 serialize: function (record) { return { props: {}, state: { runs: record.runs }, asyncData: {} }; }
 };
 globalThis.importComponent = async function () { return component; };
 globalThis.__RESUX__ = {
 route: { path: "/" },
 modules: { m1: "/m1.mjs" },
 scopes: {
 s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
 s2: { id: "s2", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {}, parentScopeId: "s1", childOrdinal: 0, childTag: "Child" }
 }
 };
 document.body.innerHTML = '<div id="c" data-rx-on-click="s2:m1:go">go</div>';
 await Promise.all([
 refreshClientChildProps("s1", { ordinal: 0, tag: "Child", props: { label: "new" } }),
 handleDelegatedEvent("click", { target: document.getElementById("c"), preventDefault: function () {}, stopPropagation: function () {} })
 ]);
 t("mounts a child once when its props refresh and a click land together", globalThis.__mounts === 1, "createScope ran " + globalThis.__mounts + " times");
`;

describe("a scope reached by a props refresh and a click at the same time", () => {
 it("mounts the child once", async () => {
 const results = await runClientEngineProbe(childPropsProbe);
 expectAllPass(results);
 expect(results.length).toBe(1);
 });
});

// A child's emit drains into the parent's handler, and the drain created the parent's scope itself - so a reader
// clicking that same parent while the drain was importing it got a second record.
const emitProbe = `
 globalThis.__mounts = 0;
 globalThis.__runs = 0;
 const component = {
 createScope: async function (serialized) {
 globalThis.__mounts = globalThis.__mounts + 1;
 await new Promise(function (resolve) { setTimeout(resolve, 15); });
 return { id: serialized.id, runs: 0, props: {}, pendingCompletions: [] };
 },
 run: function (record) { globalThis.__runs = globalThis.__runs + 1; record.runs = record.runs + 1; return []; },
 render: function () { return []; },
 serialize: function (record) { return { props: {}, state: { runs: record.runs }, asyncData: {} }; }
 };
 globalThis.importComponent = async function () { return component; };
 globalThis.__RESUX__ = {
 route: { path: "/" },
 modules: { m1: "/m1.mjs" },
 scopes: {
 s1: { id: "s1", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {} },
 s2: { id: "s2", moduleId: "m1", props: {}, state: {}, globalStateKeys: [], asyncData: {}, emits: { ping: { handler: "s1:m1:onPing" } } }
 }
 };
 document.body.innerHTML = '<div id="c" data-rx-on-click="s1:m1:go">go</div>';
 const childRecord = { id: "s2", emitQueue: [{ name: "ping", args: [{}] }] };
 await Promise.all([
 drainComponentEmits("s2", childRecord),
 handleDelegatedEvent("click", { target: document.getElementById("c"), preventDefault: function () {}, stopPropagation: function () {} })
 ]);
 t("mounts a parent once when a child emits while a click lands", globalThis.__mounts === 1, "createScope ran " + globalThis.__mounts + " times");
 t("both the emit and the click run against that one record", globalThis.__runs === 2, "run ran " + globalThis.__runs + " times");
`;

describe("a scope reached by an emit drain and a click at the same time", () => {
 it("mounts the parent once", async () => {
 const results = await runClientEngineProbe(emitProbe);
 expectAllPass(results);
 expect(results.length).toBe(2);
 });
});
