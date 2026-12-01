import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(imports: string) {
  return compileVueSource(
    `<script setup lang="ts">
import { ref } from 'vue'
${imports}
const status = ref<Status>('idle')
function go() {
  status.value = 'done'
}
</script>
<template><p>{{ status }}</p><button @click="go">go</button></template>`,
    { file: "Page.vue", id: "m0", name: "Page" },
  );
}

function setupReturn(source: string): string {
  const match = /return \{([^}]*__rx_expressions[^}]*)\}/.exec(source);
  return match?.[1] ?? "";
}

describe("type-only imports in script setup", () => {
  it.each([
    ["inline type specifier", "import { type Status } from 'resuxjs/ui'"],
    ["import type", "import type { Status } from 'resuxjs/ui'"],
    ["mixed value and type", "import { RxButton, type Status } from 'resuxjs/ui'"],
  ])("does not expose the type as a setup binding: %s", (_name, imports) => {
    const component = compile(imports);
    expect(setupReturn(component.serverSource)).not.toMatch(/\bStatus\b/);
    expect(setupReturn(component.serverSource)).toMatch(/\bstatus\b/);
  });

  it("still exposes value imports to the template", () => {
    const component = compile("import { RxButton, type Status } from 'resuxjs/ui'");
    expect(setupReturn(component.serverSource)).toMatch(/\bRxButton\b/);
  });
});
