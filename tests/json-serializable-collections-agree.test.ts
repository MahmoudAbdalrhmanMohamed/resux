import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A Map or a Set cannot cross the wire: JSON.stringify writes {} for it, so the browser would receive a value that is
// not the one the server held. The browser's copy of assertJsonSerializable rejected collections; the server's only did
// when a caller passed rejectCollections, so a Map in an event local threw in the browser and was allowed on the
// server - the worst of both, since it works in development and fails in the browser.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function load(source: string, name: string) {
  const component = compileVueSource(source, { file: `${name}.vue`, id: name, name });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".jsoncoll-"));
  tempDirs.push(dir);
  const file = path.join(dir, `${name}.mjs`);
  await writeFile(file, component.serverSource);
  return (await import(pathToFileURL(file).href)).default;
}

const message = 'event local "entry" must be JSON serializable: it holds a Map at $. Use a plain object or array.';

describe("a collection that cannot cross the wire is rejected on both sides", () => {
  it("refuses an event local that holds a Map on the server", async () => {
    const page = await load(
      `<template><button v-for="entry in entries" :key="entry" @click="pick(entry)">{{ entry }}</button></template>
<script setup>
const entries = [new Map([["a", 1]])];
function pick(entry) {}
</script>`,
      "MapLocal",
    );
    await expect(
      renderAppAsync({
        page,
        components: {},
        modules: {},
        route: { path: "/m", params: {}, query: {}, fullPath: "/m", origin: "https://example.com" } as never,
      }),
    ).rejects.toThrow(message);
  });

  it("says the same thing in the browser", async () => {
    const results = await runClientEngineProbe(`
      const cases = [new Map([["a", 1]]), new Set([1])];
      let first = "";
      try { assertJsonSerializable(cases[0], 'event local "entry"'); } catch (error) { first = error.message; }
      let second = "";
      try { assertJsonSerializable(cases[1], 'event local "entry"'); } catch (error) { second = error.message; }
      t("a Map is refused", first.indexOf("holds a Map at") > -1, first);
      t("a Set is refused", second.indexOf("holds a Set at") > -1, second);
      t("the wording is the documented one",
        first.indexOf('event local "entry" must be JSON serializable: it holds a Map at ') === 0
          && first.indexOf("Use a plain object or array.") > -1, first);
    `);
    expectAllPass(results);
  });
});
