import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import {
  renderTemplateNodesAsync,
  type ElementTemplateNode,
  type TemplateNode,
} from "../src/runtime/index.js";
import {
  clickRuntimeFixture,
  createClientRuntimeFixture,
  installClientRuntimeFixture,
  nextRuntimeImportQuery,
  waitForCondition,
} from "./helpers/runtime-fixtures.js";

function findElement(nodes: TemplateNode[], tag: string): ElementTemplateNode | undefined {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    if (node.tag === tag) return node;
    const nested = findElement(node.children, tag);
    if (nested) return nested;
  }
  return undefined;
}

describe("resumable template event locals", () => {
  it("captures only referenced v-for aliases in inline event metadata and generated handlers", async () => {
    const root = path.join(os.tmpdir(), `resux-event-local-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const page = path.join(root, "pages", "index.vue");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(
      page,
      `<script setup>\nconst locales = [{ code: 'en' }, { code: 'ar' }]\nfunction setLocale(code) { return code }\n</script>\n<template>\n  <button v-for="(item, index) in locales" :key="item.code" @click="setLocale(item.code)">{{ index }}: {{ item.code }}</button>\n</template>`,
      "utf8",
    );

    const result = await buildProject(root);
    const component = result.components.find((entry) => entry.file === page);
    expect(component).toBeTruthy();
    const button = findElement(component?.template ?? [], "button");
    expect(button).toBeTruthy();
    expect(button?.events[0]?.locals).toEqual(["item"]);
    expect(component?.clientSource).toContain("function __rx_inline_0($event, __rx_event_locals = {})");
    expect(component?.clientSource).toContain('const item = __rx_event_locals["item"]');
    expect(component?.clientSource).toContain("setLocale(item.code)");
    expect(component?.clientSource).not.toContain('const index = __rx_event_locals["index"]');
  }, 30000);

  it("rejects direct template-local callbacks that cannot be serialized for resume", async () => {
    const root = path.join(os.tmpdir(), `resux-event-local-callback-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const page = path.join(root, "pages", "index.vue");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(
      page,
      `<script setup>\nconst callbacks = [() => 'one', () => 'two']\n</script>\n<template>\n  <button v-for="callback in callbacks" @click="callback">Run</button>\n</template>`,
      "utf8",
    );

    await expect(buildProject(root)).rejects.toThrow(/direct template-local event handler "callback" cannot be resumed/i);
  }, 30000);

  it("auto-unwraps computed refs destructured from useI18n while preserving plain members", async () => {
    const root = path.join(os.tmpdir(), `resux-i18n-template-refs-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const page = path.join(root, "pages", "index.vue");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(
      page,
      `<script setup>\nconst { locale, dir, locales, setLocale } = useI18n()\n</script>\n<template>\n  <p>{{ locale }} {{ dir }}</p>\n  <button v-for="item in locales" :key="item.code" @click="setLocale(item.code)">{{ item.code }}</button>\n</template>`,
      "utf8",
    );

    const result = await buildProject(root);
    const component = result.components.find((entry) => entry.file === page);
    expect(component).toBeTruthy();
    const expressions = new Map((component?.expressions ?? []).map((entry) => [entry.original, entry.transformed]));
    expect(expressions.get("locale")).toBe("locale.value");
    expect(expressions.get("dir")).toBe("dir.value");
    expect(component?.clientSource).toContain("setLocale(item.code)");
    expect(component?.clientSource).not.toContain("locales.value");
    expect(component?.clientSource).not.toContain("setLocale.value");
  }, 30000);

  it("rejects v-model assignments that mutate a deserialized template-local alias", async () => {
    const root = path.join(os.tmpdir(), `resux-model-local-mutation-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const page = path.join(root, "pages", "index.vue");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(
      page,
      `<script setup>\nconst locales = [{ code: 'en' }, { code: 'ar' }]\n</script>\n<template>\n  <input v-for="item in locales" :key="item.code" v-model="item.code" />\n</template>`,
      "utf8",
    );

    await expect(buildProject(root)).rejects.toThrow(/cannot assign through template-local binding "item"/);
  }, 30000);

  it("captures template locals used only to address resumable v-model state", async () => {
    const root = path.join(os.tmpdir(), `resux-model-event-local-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const page = path.join(root, "pages", "index.vue");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(
      page,
      `<script setup>\nconst locales = [{ code: 'en' }, { code: 'ar' }]\nconst selected = reactive({ en: '', ar: '' })\n</script>\n<template>\n  <input v-for="item in locales" :key="item.code" v-model="selected[item.code]" />\n</template>`,
      "utf8",
    );

    const result = await buildProject(root);
    const component = result.components.find((entry) => entry.file === page);
    expect(component).toBeTruthy();
    const input = findElement(component?.template ?? [], "input");
    expect(input).toBeTruthy();
    expect(input?.events[0]?.locals).toEqual(["item"]);
    expect(component?.clientSource).toContain("function __rx_inline_0($event, __rx_event_locals = {})");
    expect(component?.clientSource).toContain('const item = __rx_event_locals["item"]');
    // `selected` is a `reactive()` local, which the compiler now classifies as a plain value, so its member target is
    // written as it was before the expression rule widened.
    expect(component?.clientSource).toContain("selected[item.code] = $event.target ? $event.target.value : \"\"");
  }, 30000);

  it("omits undefined event-local values during async SSR instead of failing serialization", async () => {
    const node: ElementTemplateNode = {
      type: "element",
      tag: "button",
      attrs: [],
      events: [{ name: "click", handler: "select", locals: ["item"] }],
      children: [{ type: "text", value: "Select" }],
    };
    const html = await renderTemplateNodesAsync(
      [node],
      {
        scope: {},
        scopeId: "s0",
        moduleId: "m0",
        route: { path: "/", params: {}, query: {} },
        runtimeConfig: { public: {} },
        components: {},
        layouts: {},
        pageMeta: {},
      } as any,
      async () => "",
      { item: undefined },
    );
    expect(html).toContain('data-rx-locals-click="{}"');
  });

  // What the browser does with the attribute, not what the source says about it: a resumed handler that declared
  // locals receives them as its second argument, and a handler that declared none keeps the one argument it always
  // had. The string this test used to assert pinned a call shape and went stale the moment locals started travelling
  // per entry; the arity rule is observable, so it is observed.
  it("gives a resumed handler its declared event locals and leaves ordinary handler arity alone", async () => {
    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <button id="with" data-rx-on-click="s0:m0:withLocals" data-rx-locals-click="{&quot;item&quot;:{&quot;code&quot;:&quot;a&quot;}}">with</button>
      <button id="without" data-rx-on-click="s0:m0:plain">without</button>
    `;
    const fixture = await createClientRuntimeFixture(
      "resux-event-locals-arity",
      (runtimeUrl) => `import { createClientComponent } from ${JSON.stringify(runtimeUrl)};
const calls = (globalThis.__rxEventLocalsCalls = []);
function record(name, args) {
  calls.push({ name, arity: args.length, locals: args[1] === undefined ? null : JSON.parse(JSON.stringify(args[1])) });
}
export default createClientComponent({
  id: "m0",
  name: "Locals",
  file: "Locals.vue",
  handlers: ["withLocals", "plain"],
  template: [{ type: "element", tag: "span", attrs: [], events: [], children: [{ type: "text", value: "x" }] }],
  async script() {
    function withLocals(...args) { record("withLocals", args); }
    function plain(...args) { record("plain", args); }
    return { withLocals, plain };
  },
});
`,
    );
    installClientRuntimeFixture(window, {}, fixture.handlerUrl);
    await import(`${fixture.runtimeUrl}?test=${nextRuntimeImportQuery()}`);
    await waitForCondition(() => Boolean(window.document.getElementById("with")));

    clickRuntimeFixture(window, "with");
    clickRuntimeFixture(window, "without");
    const calls = () => ((globalThis as Record<string, any>).__rxEventLocalsCalls ?? []) as Array<{ name: string; arity: number; locals: Record<string, unknown> | null }>;
    await waitForCondition(() => calls().length === 2);

    expect(calls()[0]).toEqual({ name: "withLocals", arity: 2, locals: { item: { code: "a" } } });
    expect(calls()[1]).toEqual({ name: "plain", arity: 1, locals: null });
  });
});
