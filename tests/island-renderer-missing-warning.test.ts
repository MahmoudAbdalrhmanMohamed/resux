import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode, type VueIslandRenderer } from "resuxjs/runtime";

// An island the manifest lists with no renderer in the loaded bundle is served as an empty container. Before this it
// said nothing at all, which is how a production deployment answered 200 with an empty island and no line anywhere.
// The line names both sides - what the manifest expected and what the bundle provided - because "no renderer at all"
// and "renderers for other islands and none for this" are different faults with different fixes.

function islandPage(name: string) {
  return defineComponent({
    id: "p1",
    name: "Page",
    file: "Page.vue",
    handlers: [],
    template: [{
      type: "element",
      tag: "VueIsland",
      events: [],
      children: [],
      attrs: [{ name: "name", kind: "static", value: name }],
    }] as TemplateNode[],
    async script() {
      return {};
    },
  });
}

async function render(
  name: string,
  known: Record<string, string>,
  options: { renderers?: Record<string, VueIslandRenderer>; dev?: boolean } = {},
) {
  const result = await renderAppAsync({
    page: islandPage(name),
    modules: { p1: "/p1.mjs" },
    vueIslands: known,
    ...(options.renderers ? { vueIslandRenderers: options.renderers } : {}),
    ...(options.dev ? { dev: true } : {}),
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return result.html;
}

describe("an island the manifest lists with no renderer says so once", () => {
  it("warns once per island per process, naming what was expected and what the bundle provided", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const known = { NoChunk: "/__resux/vue-islands/NoChunk.mjs" };
      await render("NoChunk", known);
      await render("NoChunk", known);
      await render("NoChunk", known);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0] ?? "");
      expect(line).toContain('<VueIsland name="NoChunk">');
      expect(line).toContain("lists 1 Vue island(s)");
      expect(line).toContain("no island renderer at all");
    } finally {
      warn.mockRestore();
    }
  });

  it("distinguishes a bundle that has renderers for other islands", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const known = { Missing: "/a.mjs", Present: "/b.mjs" };
      const present: VueIslandRenderer = async () => "<div></div>";
      await render("Missing", known, { renderers: { Present: present } });
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0] ?? "");
      expect(line).toContain("lists 2 Vue island(s)");
      expect(line).toContain("provided 1 renderer(s) (Present)");
      expect(line).toContain("none for this island");
    } finally {
      warn.mockRestore();
    }
  });

  it("says nothing for an island the build never listed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await render("Stranger", { Known: "/a.mjs" });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("says nothing in a dev build, where every island is listed and none has a renderer by construction", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await render("DevOnly", { DevOnly: "/a.mjs" }, { dev: true });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
