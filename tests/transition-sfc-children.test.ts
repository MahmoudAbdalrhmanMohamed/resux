import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// A page written as an SFC keeps the children of <Transition> and <TransitionGroup>. The compiler moves the
// children of a component into its default slot; these two tags are built-in boundaries, not user components,
// so their children have to stay plain children. When they were moved into a slot the server rendered an empty
// boundary and the page lost the element entirely.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function render(template: string, script = ""): Promise<string> {
  const source = `${script ? `<script setup>\n${script}\n</script>\n` : ""}<template>${template}</template>`;
  const component = compileVueSource(source, { file: "/tmp/Tr.vue", id: "tr", name: "Tr" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".tr-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Tr.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page,
    components: {},
    modules: { tr: "/tr.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

describe("SFC <Transition> keeps its children", () => {
  it("renders a static child inside the transition boundary", async () => {
    const html = await render(`<Transition name="fade"><p id="box">Static content</p></Transition>`);
    expect(html).toContain('data-rx-transition="fade"');
    expect(html).toContain('<p id="box">Static content</p>');
    expect(html).not.toContain("<Transition");
  });

  it("renders a v-if child inside the transition boundary", async () => {
    const html = await render(
      `<Transition name="fade"><p v-if="visible" id="box">Animated content</p></Transition>`,
      `const visible = ref(true)`,
    );
    expect(html).toContain('data-rx-transition="fade"');
    expect(html).toContain("Animated content");
    expect(html).toContain('data-rx-block="s0:');
  });

  it("keeps the child of a dynamic :name transition", async () => {
    const html = await render(
      `<Transition :name="effect"><p id="box">Panel</p></Transition>`,
      `const effect = ref("slide")`,
    );
    expect(html).toContain('data-rx-transition="slide"');
    expect(html).toContain('<p id="box">Panel</p>');
  });

  it("renders the list of a <TransitionGroup> inside its container", async () => {
    const html = await render(
      `<TransitionGroup name="list" tag="ul"><li v-for="item in items" :key="item">{{ item }}</li></TransitionGroup>`,
      `const items = ref([1, 2])`,
    );
    expect(html).toContain('data-rx-transition-group="true"');
    // No key reaches the markup: the children's keys travel in the payload, under the block they belong to.
    expect(html).not.toContain('key="');
    expect(html).toContain(">1<");
    expect(html).toContain(">2<");
    expect(html).not.toContain("<TransitionGroup");
  });
});
