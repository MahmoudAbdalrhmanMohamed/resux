import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import {
  getBuiltinFrameworkStyleSource,
  renderTemplateNodesAsync,
} from "resuxjs/runtime";
import { getBuiltinStyleCspHash } from "../src/runtime/resume-csp.js";
import { registeredExpressions, ssrRenderContext } from "./helpers/template-refs-fixtures.js";

async function render(template: string, state: Record<string, unknown>): Promise<string> {
  const component = compileVueSource(`<script setup lang="ts">\n</script>\n<template>\n${template}\n</template>`, {
    file: "Probe.vue",
    id: "m0",
    name: "Probe",
  });
  return renderTemplateNodesAsync(component.template, ssrRenderContext("s0", { ...state, __rx_expressions: registeredExpressions(component, state) }), async () => "");
}

describe("built-in style needs no inline style attribute", () => {
  it("v-if and v-for wrappers carry no inline style and keep their data attributes", async () => {
    const html = await render(
      `<div><p v-if="show">a</p><span v-for="n in items">x</span></div>`,
      { show: true, items: [1, 2] }
    );
    expect(html).toContain("data-rx-block=");
    expect(html).not.toMatch(/style="display:\s*contents/);
  });

  it("the built-in rule covers blocks, children and transition wrappers", () => {
    const css = getBuiltinFrameworkStyleSource();
    expect(css).toContain("[data-rx-block]");
    expect(css).toContain("[data-rx-child]");
    expect(css).toContain("[data-rx-contents]");
    expect(css).toMatch(/display:\s*contents/);
  });

  it("the style tag wraps exactly the hashed source", () => {
    const css = getBuiltinFrameworkStyleSource();
    const expected = `'sha256-${createHash("sha256").update(css, "utf8").digest("base64")}'`;
    expect(getBuiltinStyleCspHash()).toBe(expected);
  });
});
