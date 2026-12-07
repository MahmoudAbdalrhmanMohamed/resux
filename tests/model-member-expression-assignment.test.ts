import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

// Regression: rx-model/v-model on a member expression wrote to the wrong place. The read side was
// transformed to the ref's value (`form.value.name`) but the write side used the raw text
// (`form.name = $event.target.value`), so the assignment landed on the ref object itself: the input
// snapped back to its old value and the model never changed. guide/template-syntax.md documents
// `<input rx-model="form.name" />` as the form example.

const handlerOf = (clientSource: string, name: string) => {
  const start = clientSource.indexOf(`function ${name}(`);
  if (start === -1) return "";
  const end = clientSource.indexOf("\n    }", start);
  return clientSource.slice(start, end === -1 ? clientSource.length : end);
};

function compile(script: string, template: string) {
  return compileVueSource(`<script setup>\n${script}\n</script>\n<template>${template}</template>`, {
    file: "Model.vue",
    id: "m0",
    name: "Model",
  });
}

describe("rx-model on a member expression", () => {
  const component = compile(
    `const form = ref({ name: "Ann" })`,
    `<input id="in" rx-model="form.name" />`,
  );
  const handler = handlerOf(component.clientSource, "__rx_inline_0");

  it("writes through the ref's value, not onto the ref object", () => {
    expect(handler).toContain("form.value.name =");
    expect(handler).not.toMatch(/(^|[^.\w])form\.name\s*=/);
  });

  it("keeps the read side on the ref's value", () => {
    const expression = component.expressions.find((entry) => entry.original === "form.name");
    expect(expression?.transformed).toBe("form.value.name");
  });
});

describe("rx-model on other assignable shapes", () => {
  it("writes a plain ref through .value", () => {
    const component = compile(`const name = ref("Ann")`, `<input v-model="name" />`);
    expect(handlerOf(component.clientSource, "__rx_inline_0")).toContain("name.value =");
  });

  it("writes an indexed member through .value", () => {
    const component = compile(
      `const rows = ref([{ name: "Ann" }])`,
      `<input v-model="rows[0].name" />`,
    );
    expect(handlerOf(component.clientSource, "__rx_inline_0")).toContain("rows.value[0].name =");
  });

  it("assigns a checkbox array model on a member back through .value", () => {
    const component = compile(
      `const form = ref({ picks: [] })`,
      `<input type="checkbox" value="a" v-model="form.picks" />`,
    );
    const handler = handlerOf(component.clientSource, "__rx_inline_0");
    expect(handler).toContain("form.value.picks = __rx_next");
  });
});
