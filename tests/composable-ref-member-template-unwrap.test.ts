import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject, compileVueSource, TEMPLATE_REF_FACTORY_NAMES } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A setup local is read through `.value` when its initializer is a call to a name on TEMPLATE_REF_FACTORY_NAMES.
// Classification is by initializer name, so a ref that comes back out of a composable is invisible to it: the local
// is treated as a plain value and `{{ studio.label }}` reads `.label` off the ref object, which is undefined, and the
// element renders empty with no error. These tests pin the emitted shape for each form so a later change to the
// factory list cannot silently reclassify a binding, and so the member read cannot regress to an empty element.

function compile(template: string, setup: string): string {
  const source = `<script setup lang="ts">\n${setup}\n</script>\n<template><main>${template}</main></template>`;
  return compileVueSource(source, { file: "ComposableRefProbe.vue", id: "c0", name: "ComposableRefProbe" }).serverSource;
}

const composableSetup = [
  "function useStudio() { return useState('studio', () => ({ label: 'composable-label' })); }",
  "const studio = useStudio();",
].join("\n");

const inlineSetup = "const inline = useState('inline', () => ({ label: 'inline-label' }));";

describe("a member read on a ref returned by a composable is unwrapped", () => {
  it("reads the member through unref rather than off the ref object", () => {
    expect(compile("{{ studio.label }}", composableSetup)).toContain("unref(studio).label");
  });

  it("keeps the inline factory form reading through .value, as the control", () => {
    const source = compile("{{ inline.label }}", inlineSetup);
    expect(source).toContain("inline.value.label");
    expect(source).not.toContain("unref(inline");
  });

  it("leaves an explicit .value read exactly as written", () => {
    const source = compile("{{ studio.value.label }}", composableSetup);
    expect(source).toContain("studio.value.label");
    expect(source).not.toContain("unref(studio).value");
  });

  it("does not wrap a member that is called, so method receivers keep their this", () => {
    const setup = "function useHelper() { return { format() { return 'x'; } }; }\nconst helper = useHelper();";
    const source = compile("{{ helper.format() }}", setup);
    expect(source).toContain("helper.format()");
    expect(source).not.toContain("unref(helper");
  });

  it("leaves a member of a member as the plain read it is today", () => {
    // The outer read is the one that would have to unwrap, and this rule covers one member read on one local, so the
    // emitted text is asserted positively: the chain must still be there, not merely free of a helper.
    const source = compile("{{ studio.label.length }}", composableSetup);
    expect(source).toContain("studio.label.length");
    expect(source).not.toContain("unref(studio).label.length");
  });

  it("leaves a member read on a known plain value exactly as it is today", () => {
    const setup = 'const config = { label: "x" };';
    const source = compile("{{ config.label }}", setup);
    expect(source).toContain("config.label");
    expect(source).not.toContain("unref(config)");
  });

  it("leaves a member read on an imported binding as the plain read", () => {
    const setup = 'import { site } from "../site";';
    const source = compile("{{ site.title }}", setup);
    expect(source).toContain("site.title");
    expect(source).not.toContain("unref(site)");
  });

  it("compiles a member read inside an inline event handler", () => {
    // The same transform runs over handler bodies. `unref` has to be a name the capture check accepts, or a template
    // that builds on main stops building.
    const source = compile('<button @click="studio.label">x</button>', composableSetup);
    expect(source).toContain("unref(studio).label");
  });

  it("emits the handler inside the setup, after the destructure that supplies unref", () => {
    // The handler reads `unref` from the setup's own scope, not from an import: nothing in the handler's expression
    // says where that name comes from, so the nesting is what makes it resolve. A handler emitted at module scope
    // would keep every assertion above green and throw on the first click.
    const setup = `${composableSetup}\nfunction record(value: string) { console.log(value); }`;
    const source = compile('<button @click="record(studio.label)">x</button>', setup);
    const setupStart = source.indexOf("async function __rx_setup(__ctx) {");
    const destructureEnd = source.indexOf("} = __ctx;");
    const handler = source.indexOf("function __rx_inline_0(");
    expect(setupStart).toBeGreaterThan(-1);
    expect(destructureEnd).toBeGreaterThan(setupStart);
    expect(handler).toBeGreaterThan(destructureEnd);
    expect(source.slice(handler)).toContain("record(unref(studio).label)");
  });

  it("leaves a member read on props exactly as it is today", () => {
    const setup = 'const props = defineProps({ title: String });';
    const source = compile("{{ props.title }}", setup);
    expect(source).toContain("props.title");
    expect(source).not.toContain("unref(props)");
  });

  it("does not add the unref import to a component that never needs it", () => {
    // `unref` reaches the generated module from the setup destructure, so no import line may carry it in any shape.
    const source = compile("{{ inline.label }}", inlineSetup);
    expect(source).not.toMatch(/import \{[^}]*unref/);
  });

  it("names the factories the transform classifies, so the list is the contract", () => {
    expect([...TEMPLATE_REF_FACTORY_NAMES]).toEqual([
      "ref",
      "computed",
      "toRef",
      "useState",
      "useGlobalState",
      "defineModel",
      "useError",
    ]);
  });
});

// The compiler shape above says what the transform emits. This one says what a page actually serves, because the
// defect was silent: an empty element with a 200 and no error.

describe("a page serving a member read on a composable ref renders the value", () => {
  const closers: Array<() => Promise<void>> = [];
  afterAll(async () => {
    await Promise.all(closers.map((close) => close()));
  });

  it("serves the member value for the composable form and keeps the inline form working", async () => {
    const root = path.join(os.tmpdir(), `resux-composable-ref-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "composables"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "composable-ref", private: true, type: "module" }));
    await writeFile(
      path.join(root, "composables", "useStudio.ts"),
      'import { useState } from "resuxjs/runtime";\nexport function useStudio() {\n  return useState("studio", () => ({ label: "composable-label" }));\n}\n',
    );
    await writeFile(
      path.join(root, "pages", "index.vue"),
      [
        '<script setup lang="ts">',
        'import { useState } from "resuxjs/runtime";',
        'import { useStudio } from "../composables/useStudio";',
        'const inline = useState("inline", () => ({ label: "inline-label" }));',
        'const studio = useStudio();',
        "</script>",
        "<template>",
        "  <main>",
        '    <span id="composable">{{ studio.label }}</span>',
        '    <span id="inline">{{ inline.label }}</span>',
        '    <span id="explicit">{{ studio.value.label }}</span>',
        "  </main>",
        "</template>",
      ].join("\n"),
    );
    await buildProject(root);
    const handler = createResuxNodeHandler({ appRoot: root });
    const server = createServer((request, response) => handler(request, response));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();

    // The value sits inside the runtime's own marker span, so read the segment and strip the markup rather than
    // matching the text directly: an empty element and a marker-wrapped value must not both look like "no match".
    const textOf = (id: string): string => {
      const after = html.split(`id="${id}">`)[1];
      if (!after) return "MISSING";
      return after.split("</span></span>")[0].replace(/<[^>]*>/g, "").trim();
    };
    expect(textOf("composable")).toBe("composable-label");
    expect(textOf("inline")).toBe("inline-label");
    expect(textOf("explicit")).toBe("composable-label");
  });
});
