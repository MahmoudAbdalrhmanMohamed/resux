import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A fallthrough patch has to find the child's root by an attribute selector built from ids:
// [data-rx-fa-<scope>-<binding>] and the fc/fs forms. client-source/part-06.ts:1123 only adds those three shapes to the
// selector when /^[\w-]+$/ matches "<scope>-<binding>". That guard is defensive: an id carrying a character a CSS
// attribute selector cannot hold would build an invalid selector, and the patch would either throw or be dropped.
//
// A defensive guard with no reachable input is fine, but it should be proven rather than reasoned about, because a
// patch that is silently dropped is exactly the failure this codebase keeps producing. So this probe pins down both
// halves: the ids the compiler and the runtime actually produce are all selector-safe, and the guard behaves at the
// boundary it was written for.

const sfc = `<template>
  <div class="a" :title="t" :data-x="t" :class="{ on: t }" :style="{ color: c }">
    <p v-if="t">{{ t }}</p>
    <span v-for="(item, i) in list" :key="i" :data-i="item">{{ item }}</span>
  </div>
</template>
<script setup>
import { ref } from "resuxjs";
const t = ref("x");
const c = ref("red");
const list = ref([1, 2]);
</script>
`;

function collectIds(value: unknown, key: string, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectIds(item, key, found);
    }
    return found;
  }
  if (value && typeof value === "object") {
    for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
      if (entryKey === key && typeof entryValue === "string") {
        found.push(entryValue);
      }
      collectIds(entryValue, key, found);
    }
  }
  return found;
}

describe("the fallthrough marker selector guard", () => {
  it("only ever sees ids a CSS attribute selector can carry", async () => {
    const compiled = compileVueSource(sfc, { file: "Guard.vue", id: "m1", name: "Guard" });
    const bindingIds = collectIds(compiled.template, "bindingId");
    const blockIds = collectIds(compiled.template, "blockId");
    expect(bindingIds.length).toBeGreaterThan(3);
    expect(blockIds.length).toBeGreaterThan(0);
    for (const id of [...bindingIds, ...blockIds]) {
      expect(id, `id ${JSON.stringify(id)} would break [data-rx-fa-<scope>-<id>]`).toMatch(/^[\w-]+$/);
    }
  });

  it("only ever sees scope ids a CSS attribute selector can carry", async () => {
    const page = defineComponent({
      id: "p1",
      name: "Page",
      file: "Page.vue",
      handlers: [],
      async script(ctx) {
        return { t: ctx.ref("t") };
      },
      template: [{ type: "element", tag: "div", events: [], attrs: [{ kind: "dynamic", name: "title", value: "t.value", bindingId: "b1" }], children: [] }] as unknown as TemplateNode[],
    });
    const result = await renderAppAsync({
      page,
      components: {},
      modules: { p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
    });
    const scopeIds = Object.keys((result.payload as { scopes?: Record<string, unknown> }).scopes ?? {});
    expect(scopeIds.length).toBeGreaterThan(0);
    for (const id of scopeIds) {
      expect(id, `scope id ${JSON.stringify(id)} would break [data-rx-fa-<scope>-<binding>]`).toMatch(/^[\w-]+$/);
    }
  });

  it("drops the fallthrough shapes for an id the selector cannot carry, instead of building a broken selector", async () => {
    const results = await runClientEngineProbe(`
      const safe = managedTeleportPatchSelector("s0", { type: "attr", id: "b1" });
      t("safe id keeps the fallthrough shapes", safe.includes("[data-rx-fa-s0-b1]") && safe.includes("[data-rx-fc-s0-b1]") && safe.includes("[data-rx-fs-s0-b1]"), safe);
      t("safe id still searches the plain marker", safe.includes('[data-rx-attr-b1="s0:b1"]'), safe);
      const unsafe = managedTeleportPatchSelector("s0", { type: "attr", id: "b.1" });
      t("unsafe id drops the fallthrough shapes", !unsafe.includes("data-rx-fa-") && !unsafe.includes("data-rx-fc-") && !unsafe.includes("data-rx-fs-"), unsafe);
      t("unsafe id keeps the plain marker", unsafe === '[data-rx-attr-b.1="s0:b.1"]', unsafe);
      // The residual, recorded rather than glossed over: the plain shape is built unconditionally, and a dot in the
      // attribute name makes that one invalid too. So the guard covers three of the four shapes, not all four. The two
      // id tests above are what keep this unreachable; if an id could ever carry a dot, this is the line that throws.
      let plainThrows = false;
      try {
        document.querySelector(unsafe);
      } catch {
        plainThrows = true;
      }
      t("the plain shape the guard leaves behind is not a valid selector", plainThrows, unsafe);
    `);
    expectAllPass(results);
  });
});
