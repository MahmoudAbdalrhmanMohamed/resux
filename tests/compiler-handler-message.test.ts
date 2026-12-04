import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";

function compile(template: string, script = ""): () => unknown {
  return () =>
    compileVueSource(
      `<script setup lang="ts">\n${script}\n</script>\n\n<template>\n${template}\n</template>`,
      { file: "Save.vue", id: "m0", name: "Save" },
    );
}

function message(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("expected the template to fail to compile");
}

describe("template handler errors name the Resux replacement", () => {
  it("points $emit at defineEmits and a top-level handler", () => {
    const text = message(compile(`<button @click="$emit('save')">Save</button>`));
    expect(text).toContain('"$emit" is not available in Resux templates');
    expect(text).toContain("defineEmits");
    expect(text).toContain("emit(\"save\")");
    expect(text).not.toContain("globalThis.$emit");
  });

  it("points other Vue instance members at a script setup equivalent", () => {
    expect(message(compile(`<button @click="$refs.input.focus()">Focus</button>`))).toContain("template ref");
    expect(message(compile(`<button @click="$parent.close()">Close</button>`))).toContain("as a prop");
  });

  it("keeps the resumability message for a capture that is not a Vue instance member", () => {
    const text = message(compile(`<button @click="missing()">Go</button>`));
    expect(text).toContain('captures "missing"');
    expect(text).toContain("globalThis.missing");
  });

  it("still compiles the supported defineEmits pattern", () => {
    expect(() =>
      compile(
        `<button @click="save">Save</button>`,
        `const emit = defineEmits(["save"]);\nfunction save() { emit("save"); }`,
      ),
    ).not.toThrow();
  });
});
