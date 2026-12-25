import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderAppAsync, type TemplateNode, type VueIslandRenderer } from "resuxjs/runtime";
import { ensureResuxServerBundle } from "../src/deploy/common.js";

// Two ways to ship a deployment that answers 200 on every route and renders nothing, and the one line that makes the
// second one visible.
//
// The build-time half: a deploy target ships what it renders. If the build found islands and compiled no renderer, or
// compiled renderers and the bundle that carries them is not in the build output, the deploy step must refuse the
// artifact. Before this, both cases shipped silently: the copy was skipped when the bundle was missing, and the only
// loud check was for server/manifest.mjs, which exists either way.
//
// The request-time half: an island the manifest lists with no renderer in the loaded bundle is served as an empty
// container, which is what production did with no log line at all.

const islands = (entries: string) => `export const vueIslands = {\n${entries}\n};\n`;
const renderers = (entries: string) => `export const vueIslandRenderers = {\n${entries}\n};\n`;

async function fakeBuild(options: { manifest: string; withBundle: boolean }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-island-"));
  await mkdir(path.join(root, ".resux", "server"), { recursive: true });
  await writeFile(path.join(root, ".resux", "server", "manifest.mjs"), options.manifest, "utf8");
  if (options.withBundle) {
    await mkdir(path.join(root, ".resux", "server-bundle", "chunks"), { recursive: true });
    await writeFile(path.join(root, ".resux", "server-bundle", "index.mjs"), "export {};\n", "utf8");
  }
  const target = path.join(root, "function", ".resux", "server-bundle");
  return { root, target, cleanup: () => rm(root, { recursive: true, force: true }) };
}

describe("a deployment refuses an artifact that would render no island", () => {
  it("fails when the build found islands and compiled no renderer", async () => {
    const build = await fakeBuild({
      manifest: islands('"Checkout": "/__resux/vue-islands/Checkout.mjs"') + "export const vueIslandCss = {};\n",
      withBundle: true,
    });
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).rejects.toThrow(/missing the Vue island renderer/);
      await expect(ensureResuxServerBundle(build.root, [build.target])).rejects.toThrow(/found 1 island\(s\)/);
    } finally {
      await build.cleanup();
    }
  });

  it("takes the island count the build wrote, not a count of the list it was written beside", async () => {
    // The count is the build's own number. The list here is deliberately in a shape the reader cannot parse, so the two
    // sources disagree on purpose: the parse answers "cannot read" and the count answers 2. A fixture whose list parsed
    // to the same number would pass with the count branch deleted, which is a test measuring a proxy rather than the
    // thing it names.
    const build = await fakeBuild({
      manifest: 'export const vueIslands = {\n  Checkout => "/__resux/vue-islands/Checkout.mjs",\n  Cart => "/__resux/vue-islands/Cart.mjs"\n};\n'
        + "export const vueIslandCount = 2;\n",
      withBundle: true,
    });
    try {
      const refusal = await ensureResuxServerBundle(build.root, [build.target]).then(() => null, (error: Error) => error);
      expect(refusal?.message).toMatch(/found 2 island\(s\)/);
      expect(refusal?.message).not.toMatch(/cannot read the Vue island list/);
    } finally {
      await build.cleanup();
    }
  });

  it("refuses an artifact whose island list it cannot read, instead of reading it as no islands", async () => {
    // An older manifest with no count export is read by parsing its list. A list that is not empty but parses to no
    // entries means the shape changed under the reader, and "no islands" is the one answer it must not give: that is
    // the artifact this guard exists to stop, waved through by a parse that failed quietly.
    const build = await fakeBuild({
      manifest: 'export const vueIslands = {\n  Checkout => "/__resux/vue-islands/Checkout.mjs"\n};\n',
      withBundle: true,
    });
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).rejects.toThrow(/cannot read the Vue island list/);
    } finally {
      await build.cleanup();
    }
  });

  it("deploys a browser-only app, and says what it ships, when the build recorded that opt-out", async () => {
    const build = await fakeBuild({
      manifest: islands('"Checkout": "/__resux/vue-islands/Checkout.mjs"')
        + "export const vueIslandCss = {};\nexport const islandsServer = \"client-only\";\n",
      withBundle: true,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).resolves.toBeUndefined();
      expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).toMatch(/the build continued because islands\.server is "client-only"/);
    } finally {
      warn.mockRestore();
      await build.cleanup();
    }
  });

  it("fails when the renderers exist and the bundle that carries them does not", async () => {
    const build = await fakeBuild({
      manifest: islands('"Checkout": "/__resux/vue-islands/Checkout.mjs"') + renderers('"Checkout": "/x.mjs"'),
      withBundle: false,
    });
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).rejects.toThrow(/server-bundle/);
      await expect(ensureResuxServerBundle(build.root, [build.target])).rejects.toThrow(/empty container/);
    } finally {
      await build.cleanup();
    }
  });

  it("copies the bundle for a healthy build, so the check is not a check that fails everything", async () => {
    const build = await fakeBuild({
      manifest: islands('"Checkout": "/__resux/vue-islands/Checkout.mjs"') + renderers('"Checkout": "/x.mjs"'),
      withBundle: true,
    });
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).resolves.toBeUndefined();
      const { readFile } = await import("node:fs/promises");
      expect(await readFile(path.join(build.target, "index.mjs"), "utf8")).toContain("export {}");
    } finally {
      await build.cleanup();
    }
  });

  it("leaves an app with no islands alone", async () => {
    const build = await fakeBuild({ manifest: "export const vueIslands = {\n};\n", withBundle: false });
    try {
      await expect(ensureResuxServerBundle(build.root, [build.target])).resolves.toBeUndefined();
    } finally {
      await build.cleanup();
    }
  });
});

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

async function render(name: string, known: Record<string, string>, renderers?: Record<string, VueIslandRenderer>) {
  const result = await renderAppAsync({
    page: islandPage(name),
    modules: { p1: "/p1.mjs" },
    vueIslands: known,
    ...(renderers ? { vueIslandRenderers: renderers } : {}),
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
      await render("Missing", known, { Present: present });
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
});
