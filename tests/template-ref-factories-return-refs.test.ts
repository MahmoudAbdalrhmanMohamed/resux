import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource, TEMPLATE_REF_FACTORY_NAMES } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// The template transform reads a setup local through `.value` when the local was initialized from one of
// TEMPLATE_REF_FACTORY_NAMES (src/compiler/index.ts). That is only correct if the factory really returns a ref:
// a factory that returns a plain value (useResuxImage returns the image URL builder, a function) makes every
// template read of that local render undefined, silently, or throw "x.value is not a function" when called.
//
// So each listed name is called for real through a rendered page and checked with isRef(). A name added to the
// list without a probe here fails, and a probe whose factory is not ref-like fails with what the factory returned.

type Probe = { call: string };

const probes: Record<string, Probe> = {
  ref: { call: "ref(0)" },
  computed: { call: "computed(() => 1)" },
  toRef: { call: "toRef(() => 1)" },
  useState: { call: "useState('ref-guard-key', () => 7)" },
  useGlobalState: { call: "useGlobalState('ref-guard-global', () => 7)" },
  defineModel: { call: "defineModel('value')" },
  useAsyncData: { call: "useAsyncData('ref-guard-async', async () => 1)" },
  useFetch: { call: "useFetch('/api/ref-guard')" },
  useError: { call: "useError()" }
};

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function renderLocalInitializedFrom(name: string, call: string): Promise<string> {
  // Read in setup, not in the template: the point of the check is the property the codegen relies on, and a
  // template read would already have gone through `.value`.
  const source = `<script setup>\nconst probe = ${call}\nconst shape = (probe !== null && (typeof probe === 'object' || typeof probe === 'function') && 'value' in probe) ? 'ref' : 'not-ref'\n</script>\n<template><main><h1 id="t">{{ shape }}</h1></main></template>`;
  const component = compileVueSource(source, { file: "RefGuard.vue", id: "g0", name: "RefGuard" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".refguard-"));
  tempDirs.push(dir);
  const file = path.join(dir, `RefGuard-${name}.mjs`);
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page,
    pageProps: {},
    components: {},
    modules: { g0: "/g0.mjs" },
    runtimeConfig: { public: {} },
    route: { path: "/ref-guard", params: {}, query: {}, fullPath: "/ref-guard", origin: "https://example.com" } as never
  });
  const match = /<h1[^>]*id="t"[^>]*>([\s\S]*?)<\/h1>/.exec(result.html);
  return match ? match[1].replace(/<[^>]+>/g, "").trim() : `<no h1 in ${result.html.slice(0, 120)}>`;
}

describe("every name the compiler unwraps with .value returns a ref", () => {
  for (const name of TEMPLATE_REF_FACTORY_NAMES) {
    it(`${name}() returns a ref`, async () => {
      const probe = probes[name];
      expect(
        probe,
        `${name} is in TEMPLATE_REF_FACTORY_NAMES but has no probe. Add one that proves ${name}() returns a ref, or take ${name} off the list.`
      ).toBeDefined();
      const rendered = await renderLocalInitializedFrom(name, probe.call);
      expect(
        rendered,
        `${name}() does not return a ref. The compiler reads a local initialized from ${name}() through \`.value\`, so the local has no \`value\` property for the template to read and every template read of that local renders undefined (or throws "x.value is not a function" when the local is called). Take ${name} off TEMPLATE_REF_FACTORY_NAMES unless the codegen rule changes.`
      ).toBe("ref");
    });
  }
});

describe("useResuxImage is a builder, not a ref", () => {
  // It returns ResuxImageBuilder, a function (src/runtime/index.ts:294). Listing it made the compiler read
  // `image.value`, so `{{ typeof image }}` rendered "undefined" and `{{ image('/a.jpg') }}` threw
  // "image.value is not a function".
  const source = `<script setup>\nconst image = useResuxImage()\nconst kind = typeof image\n</script>\n<template><main><h1 id="t">{{ kind }}|{{ image('/a.jpg', { width: 100 }) }}</h1></main></template>`;

  it("compiles the local as itself, not as .value", () => {
    const component = compileVueSource(source, { file: "Image.vue", id: "i0", name: "Image" });
    const expressions = [...component.serverSource.matchAll(/"(__rx_expr_\d+)": function[\s\S]*?return \(([^\n]*)\);\n        \},/g)].map((m) => m[2]);
    expect(expressions.join("\n")).not.toContain("image.value");
    expect(expressions.join("\n")).toContain("image('/a.jpg'");
  });

  it("renders the builder's URL from the template", async () => {
    const component = compileVueSource(source, { file: "Image.vue", id: "i0", name: "Image" });
    const dir = await mkdtemp(path.join(process.cwd(), "tests", ".refguard-"));
    tempDirs.push(dir);
    const file = path.join(dir, "Image.mjs");
    await writeFile(file, component.serverSource);
    const page = (await import(pathToFileURL(file).href)).default;
    const result = await renderAppAsync({
      page,
      pageProps: {},
      components: {},
      modules: { i0: "/i0.mjs" },
      runtimeConfig: { public: {} },
      route: { path: "/image", params: {}, query: {}, fullPath: "/image", origin: "https://example.com" } as never
    });
    expect(result.html).toContain("function");
    expect(result.html).toMatch(/\/__resux\/image|\/_resux\/generated\/images/);
  });
});
