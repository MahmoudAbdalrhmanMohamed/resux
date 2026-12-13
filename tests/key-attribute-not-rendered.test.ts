import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMediaEndpointFixture, type MediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

// Vue never renders `key`: it is a vnode hint. Resux compiled it as an ordinary attribute, so
// <li v-for="task in tasks" :key="task.id"> rendered key="1" into the page. The compiled data keeps the key (the client
// matches component children and transition groups by it), and the DOM carries it as data-key, which is where the
// transition-group reader already looks.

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

  it("keeps the key in the DOM where keyed matching reads it", () => {
    expect(html).toMatch(/<li[^>]*data-key="1"/);
    expect(html).toMatch(/<li[^>]*data-key="2"/);
  });

  it("still renders the list", () => {
    expect(html).toContain("first");
    expect(html).toContain("second");
  });
});
