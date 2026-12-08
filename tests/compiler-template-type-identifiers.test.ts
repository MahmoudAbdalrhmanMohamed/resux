import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(template: string) {
  return compileVueSource(
    `<script setup lang="ts">
import { ref } from 'vue'
import type { Shop } from './types'
const shop = ref<Shop | null>(null)
function pick<T>(value: T) { return value }
</script>
${template}`,
    { file: "Page.vue", id: "m0", name: "Page" },
  );
}

describe("types used in template expressions", () => {
  it("does not turn a cast's type into a scope binding", () => {
    const component = compile("<template><p>{{ (shop as Shop).name }}</p></template>");
    expect(component.clientSource).not.toMatch(/\blet Shop\b/);
    expect(component.serverSource).not.toMatch(/\blet Shop\b/);
  });

  it("does not turn a generic type argument into a scope binding", () => {
    const component = compile("<template><p>{{ pick<Shop>(shop) }}</p></template>");
    expect(component.clientSource).not.toMatch(/\blet Shop\b/);
    expect(component.serverSource).not.toMatch(/\blet Shop\b/);
  });

  it("keeps the value binding the expression actually reads", () => {
    const component = compile("<template><p>{{ (shop as Shop).name }}</p></template>");
    expect(component.clientSource).toMatch(/\blet shop\b/);
  });
});
