import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(template: string) {
  return compileVueSource(
    `<script setup lang="ts">
import { ref } from 'vue'
const items = ref<string[]>([])
async function pick(next: string) {
  const result = await $fetch<{ items: string[] }>('/api/items?f=' + next)
  items.value = result.items
}
function clear() { items.value = [] }
</script>
<template>${template}</template>`,
    { file: "Page.vue", id: "m0", name: "Page" },
  );
}

function inlineHandlerBody(source: string): string {
  const match = /function __rx_inline_\d+\(\$event, __rx_event_locals = \{\}\) \{([\s\S]*?)\n\}/.exec(source);
  return match?.[1] ?? "";
}

// The invariant: the generated handler hands back the value of its expression, so the delegated dispatcher can
// await an async handler before it renders patches, and calls the value when the expression is itself a function.
function expectHandlerReturnsValue(template: string, expression: string) {
  const body = inlineHandlerBody(compile(template).clientSource);
  expect(body).toContain(`const __rx_handler_value = (${expression});`);
  expect(body).toContain(
    'return typeof __rx_handler_value === "function" ? __rx_handler_value($event) : __rx_handler_value;',
  );
}

describe("an inline event handler", () => {
  it("returns an async call so it is awaited before the patch renders", () => {
    expectHandlerReturnsValue(`<button @click="pick('bowl')">pick</button>`, "pick('bowl')");
  });

  it("returns a call with arguments on a ref method", () => {
    expectHandlerReturnsValue(`<button @click="items.push('x')">add</button>`, "items.value.push('x')");
  });

  it("returns a plain call", () => {
    expectHandlerReturnsValue(`<button @click="clear()">clear</button>`, "clear()");
  });

  it("calls an expression that evaluates to a function", () => {
    expectHandlerReturnsValue(`<button @click="() => clear()">clear</button>`, "() => clear()");
  });
});
