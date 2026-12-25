import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

// `reactive()` returns a proxy of the object it is handed, never a ref, so a read of that local needs no `unref`. The
// compiler classified it as unclassified and wrapped every read, which is correct (`unref` returns the proxy) and costs
// seven bytes per read. This pins the classification, and pins `readonly()` out of it: `readonly(someRef)` is a ref, so
// a plain read there would print the ref object.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "ReactiveProbe.vue", id: "c0", name: "ReactiveProbe" }).serverSource;
}

describe("a reactive() local reads as a plain value", () => {
  it("leaves a member read alone", () => {
    const source = compile("{{ state.label }}", "const state = reactive({ label: 'x' });");
    expect(source).toContain("state.label");
    expect(source).not.toContain("unref(state)");
  });

  it("leaves a bare local and a larger expression alone", () => {
    const source = compile('{{ state }}{{ state.label + "!" }}', "const state = reactive({ label: 'x' });");
    expect(source).not.toContain("unref(state)");
  });

  it("leaves a v-model member target alone", () => {
    const source = compile('<input v-model="state.label">', "const state = reactive({ label: 'x' });");
    expect(source).toContain("state.label");
    expect(source).not.toContain("unref(state)");
  });

  it("still unwraps a ref a composable returned, the control", () => {
    const setup = "function useStudio() { return useState('studio', () => ({ label: 'x' })); }\nconst studio = useStudio();";
    expect(compile("{{ studio.label }}", setup)).toContain("unref(studio).label");
  });

  it("still unwraps a readonly() local, which may hold a ref", () => {
    const source = compile("{{ view.label }}", "const view = readonly({ label: 'x' });");
    expect(source).toContain("unref(view).label");
  });
});
