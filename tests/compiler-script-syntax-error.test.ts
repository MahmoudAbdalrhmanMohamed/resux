import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { compileVueSource, ResuxCompileError } from "resuxjs/compiler";

// A script the compiler cannot transpile used to be written out as a module anyway: the build succeeded, and the
// first request died with Node's own "Unexpected token" stack as the response body, naming neither the file nor the
// line. The compiler now refuses it, so the error the dev server already knows how to render is the one a person
// gets. The second test is the one that matters: the check must not touch a script that is fine.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses a script it cannot transpile, naming the file", () => {
  const file = "/app/pages/broken.vue";
  const source = `<template>
  <main><h1>broken</h1></main>
</template>

<script setup lang="ts">
const broken = ;
</script>
`;
  let error: unknown;
  try {
    compileVueSource(source, { file, id: "m0", name: "Broken" });
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ResuxCompileError);
  const message = (error as Error).message;
  expect(message).toMatch(/broken\.vue/);
  expect(message).toMatch(/expected/i);
});

it("compiles a component whose script is fine, template included", async () => {
  // A template component is the half the first attempt broke: diagnostics on the generated module reported a
  // property-assignment error on a component that compiles perfectly.
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-script-diagnostics-"));
  roots.push(root);
  const file = path.join(root, "AppFooter.vue");
  const source = `<script setup lang="ts">
import { ref } from "vue";

type Props = { year?: number };
const props = withDefaults(defineProps<Props>(), { year: 2026 });
const label = ref<string>("Resux");
const shout = () => label.value.toUpperCase();
</script>

<template>
  <footer class="footer">
    <span>{{ shout() }}</span>
    <span>{{ props.year }}</span>
  </footer>
</template>
`;
  await writeFile(file, source, "utf8");
  const compiled = compileVueSource(source, { file, id: "m0", name: "AppFooter" });
  expect(compiled.serverSource).toContain("export default");
  expect(compiled.serverSource).toContain("__template");
});
