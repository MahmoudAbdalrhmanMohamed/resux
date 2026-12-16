import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// Vue never renders `key`: it is a vnode hint. Resux compiled it as an ordinary attribute, so
// <li v-for="task in tasks" :key="task.id"> rendered key="1" into the page. The compiled data keeps the key, and the
// payload carries it per block, which is where a transition group reads it: no attribute in the markup holds it any more.

let fixture: MediaEndpointFixture;
let html = "";

beforeAll(async () => {
  fixture = await startMediaEndpointFixture(
    "key-attribute",
    {},
    {
      page: `<script setup>
const tasks = ref([
  { id: 1, title: "first" },
  { id: 2, title: "second" }
])
</script>
<template><main><ul><li v-for="task in tasks" :key="task.id">{{ task.title }}</li></ul></main></template>`,
    },
  );
  html = await (await fetch(`${fixture.base}/`)).text();
});

afterAll(async () => {
  await fixture.close();
});

describe("a keyed v-for", () => {
  it("renders no key attribute", () => {
    expect(html).not.toMatch(/\skey="/);
  });

  it("carries no key in the markup at all", () => {
    // Neither the invalid key attribute nor the data-key stand-in reaches the page. The client pairs children by the
    // keys the server records in the payload, which an innerHTML rewrite of the block's children cannot take away;
    // tests/transition-group-key-payload.test.ts pins that payload, and this file pins the markup.
    expect(html).not.toMatch(/data-key=/);
    expect(html).not.toMatch(/\skey="/);
  });

  it("still renders the list", () => {
    expect(html).toContain("first");
    expect(html).toContain("second");
  });
});
