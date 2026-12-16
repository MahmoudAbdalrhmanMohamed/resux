import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractSourceBlock } from "./helpers/source-block.js";
import { ASYNC_DATA_RESOURCE_REF_PROPERTIES, compileVueSource, TEMPLATE_REF_FACTORY_NAMES } from "resuxjs/compiler";

// useAsyncData and useFetch return an AsyncDataResource (src/runtime/index.ts), not a ref. Reading the resource
// itself through `.value` is wrong: `{{ request }}` is the object. Reading one of the resource's ref-valued
// properties is right: `{{ request.data }}` means `request.data.value`.
//
// So the two names stay out of TEMPLATE_REF_FACTORY_NAMES, and the expression transform appends `.value` to the
// property instead, using the property set enumerated from the type in ASYNC_DATA_RESOURCE_REF_PROPERTIES.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "AsyncDataProbe.vue", id: "a0", name: "AsyncDataProbe" }).serverSource;
}

const asyncSetup = "const request = useAsyncData('probe-key', async () => ({ items: [1, 2, 3] }))";

describe("a template expression reading an AsyncDataResource property unwraps that property", () => {
  it("reads request.data through .value", () => {
    expect(compile("{{ request.data }}", asyncSetup)).toContain("request.data.value");
  });

  it("reads request.pending through .value inside a condition", () => {
    expect(compile("{{ request.pending ? 'loading' : 'done' }}", asyncSetup)).toContain(
      "request.pending.value ? 'loading' : 'done'"
    );
  });

  it("keeps a property chain working after the unwrapped property", () => {
    expect(compile("{{ request.data.items.length }}", asyncSetup)).toContain("request.data.value.items.length");
  });

  it("reads request.error through .value", () => {
    expect(compile("{{ request.error }}", asyncSetup)).toContain("request.error.value");
  });

  it("reads request.value through .value", () => {
    expect(compile("{{ request.value }}", asyncSetup)).toContain("request.value.value");
  });

  it("does not unwrap the resource itself", () => {
    expect(compile("{{ request }}", asyncSetup)).not.toContain("request.value");
  });

  it("unwraps a useFetch resource the same way", () => {
    const setup = "const feed = useFetch('/api/probe')";
    expect(compile("{{ feed.data }}", setup)).toContain("feed.data.value");
    expect(compile("{{ feed }}", setup)).not.toContain("feed.value");
  });

  it("leaves a ref local holding an object alone: the ref wins, the object's keys are not unwrapped", () => {
    const setup = "const other = ref({ data: 1 })";
    expect(compile("{{ other.data }}", setup)).toContain("other.value.data");
  });

  it("keeps the destructured form byte for byte", () => {
    const setup = "const { data, pending, error } = useAsyncData('probe-key', async () => ({ items: [1, 2, 3] }))";
    expect(compile("{{ data }}", setup)).toContain("data.value");
    expect(compile("{{ pending ? 'loading' : 'done' }}", setup)).toContain("pending.value ? 'loading' : 'done'");
    expect(compile("{{ error }}", setup)).toContain("error.value");
  });
});

describe("every template path unwraps the property, not just interpolation", () => {
  it("v-if reads the property ref", () => {
    expect(compile('<h1 v-if="request.pending">wait</h1>', asyncSetup)).toContain("request.pending.value");
  });

  it("v-else-if reads the property ref", () => {
    const html = compile('<h1 v-if="request.data">a</h1><h1 v-else-if="request.error">b</h1>', asyncSetup);
    expect(html).toContain("request.data.value");
    expect(html).toContain("request.error.value");
  });

  it("v-show reads the property ref", () => {
    expect(compile('<h1 v-show="request.pending">wait</h1>', asyncSetup)).toContain("request.pending.value");
  });

  it("v-for reads the property ref", () => {
    expect(compile('<ul><li v-for="item in request.data.items">{{ item }}</li></ul>', asyncSetup)).toContain(
      "request.data.value.items"
    );
  });

  it("an attribute binding reads the property ref", () => {
    expect(compile('<h1 :title="request.data.name">t</h1>', asyncSetup)).toContain("request.data.value.name");
  });

  it("an event handler reads the property ref", () => {
    expect(compile('<button @click="request.data.items.push(4)">add</button>', asyncSetup)).toContain(
      "request.data.value.items.push"
    );
  });

  it("v-model reads the property ref", () => {
    expect(compile('<input v-model="request.data.name" />', asyncSetup)).toContain("request.data.value.name");
  });

  it("never unwraps the same property twice", () => {
    // v-if is transformed twice on the way through the compiler (the caller transforms it, then the node does).
    // Passing the async-data set into both passes produced request.pending.value.value, which reads .value off
    // undefined and renders the false branch every time.
    const html = compile('<h1 v-if="request.pending">wait</h1>', asyncSetup);
    expect(html).not.toContain(".value.value");
  });

  it("keeps an explicit .value read of the resource property exactly as written", () => {
    const html = compile("{{ request.data.value }}", asyncSetup);
    expect(html).toContain("request.data.value");
    expect(html).not.toContain(".value.value");
    expect(compile("{{ request.pending.value }}", asyncSetup)).not.toContain(".value.value");
  });
});

describe("the enumerated property set matches the AsyncDataResource type", () => {
  it("every ref-valued property of AsyncDataResource is in ASYNC_DATA_RESOURCE_REF_PROPERTIES", async () => {
    const source = await readFile(path.join(process.cwd(), "src", "runtime", "index.ts"), "utf8");
    const block = extractSourceBlock(source, "export interface AsyncDataResource<T = unknown> {");
    // The property list alone cannot tell a correct slice from a wide one, so the block itself is asserted: it ends at
    // the interface's closing brace, it carries one top-level declaration rather than the rest of the file, and exactly
    // two of its lines start at column 0 - the declaration and that brace. The export count catches a slice that runs
    // to the next export; the column-0 count catches one that runs a single brace past, which is the narrower miss.
    // `endsWith` guards a caller that passes a different end marker, nothing else.
    expect(block.endsWith("\n}")).toBe(true);
    expect(block.match(/^export /gm) ?? []).toHaveLength(1);
    expect(block.match(/^\S/gm) ?? []).toHaveLength(2);
    const refProperties = [...block.matchAll(/^ {2}(\w+): Ref</gm)].map((match) => match[1]).sort();
    expect(refProperties.length).toBeGreaterThan(0);
    expect(refProperties).toEqual([...ASYNC_DATA_RESOURCE_REF_PROPERTIES].sort());
  });
});

describe("the async-data names stay off the ref-factory list", () => {
  it("TEMPLATE_REF_FACTORY_NAMES does not list useAsyncData or useFetch", () => {
    // A resource has a `value` property, so the "does the factory return a ref" probe cannot catch these two:
    // the codegen assertion above is the guard. This one names the reason the list changed.
    expect(TEMPLATE_REF_FACTORY_NAMES as readonly string[]).not.toContain("useAsyncData");
    expect(TEMPLATE_REF_FACTORY_NAMES as readonly string[]).not.toContain("useFetch");
  });

  it("the whole-resource read compiles to the bare local", () => {
    // If useAsyncData went back on TEMPLATE_REF_FACTORY_NAMES this becomes `request.value` and the page renders
    // the resource's contents instead of the resource. The "does it return a ref" probe cannot catch that: a
    // resource does have a `value` property.
    const source = `<script setup lang="ts">\n${asyncSetup}\n</script>\n<template><main>{{ request }}</main></template>`;
    const serverSource = compileVueSource(source, { file: "AsyncDataProbe.vue", id: "a0", name: "AsyncDataProbe" })
      .serverSource;
    const expression = /__rx_expr_0": function[\s\S]*?return \(([^;]*)\);/.exec(serverSource)?.[1] ?? "";
    expect(expression).toBe("request");
  });
});
