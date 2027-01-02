import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { moduleHandlerEntry } from "../src/cli.js";
import { importsDtsForLocation, inferComponentName } from "../src/compiler/index.js";

// Three decisions that compare a path with a root, each left on a raw spelling by the 1.20.3 separator fix. None can fire
// while every caller spells a path the way the build resolved it, and each is a latent bug the moment one does not: a
// symlinked, junctioned or short-named root, or a directory whose name starts with two dots.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) await rm(root, { recursive: true, force: true });
});

/** A project whose root has two spellings: `real` and a symlink to it, `link`. */
async function project() {
  const base = await mkdtemp(path.join(os.tmpdir(), "resux-path-sites-"));
  roots.push(base);
  const real = path.join(base, "real");
  await mkdir(path.join(real, "components", "admin"), { recursive: true });
  await mkdir(path.join(real, "server"), { recursive: true });
  await mkdir(path.join(real, "..foo"), { recursive: true });
  await mkdir(path.join(real, ".resux", "types"), { recursive: true });
  await writeFile(path.join(real, "app.vue"), "<template><div /></template>\n");
  await writeFile(path.join(real, "components", "admin", "UserCard.vue"), "<template><div /></template>\n");
  await writeFile(path.join(real, "server", "handler.ts"), "export default () => {};\n");
  await writeFile(path.join(real, "..foo", "handler.ts"), "export default () => {};\n");
  const link = path.join(base, "link");
  await symlink(real, link, "dir");
  return { real, link };
}

describe("a module handler is placed relative to the app root it lives under", () => {
  it("rewrites a handler reached through another spelling of the same root", async () => {
    const { real, link } = await project();
    const entry = { route: "/api/thing", handler: path.join(real, "server", "handler.ts") };
    // The build resolved the app root through the link and the module reported the file through the real path.
    expect(moduleHandlerEntry(link, entry).handler).toBe("./server/handler.ts");
    expect(moduleHandlerEntry(real, entry).handler).toBe("./server/handler.ts");
  });

  it("keeps a handler under a directory named ..foo relative, rather than reading it as outside", async () => {
    const { real } = await project();
    const entry = { route: "/api/thing", handler: path.join(real, "..foo", "handler.ts") };
    expect(moduleHandlerEntry(real, entry).handler).toBe("./..foo/handler.ts");
  });

  it("leaves a handler outside the app root absolute", async () => {
    const { real } = await project();
    const outside = path.join(path.dirname(real), "shared", "handler.ts");
    expect(moduleHandlerEntry(real, { route: "/api/thing", handler: outside }).handler).toBe(outside);
  });
});

describe("a component's name comes from the directory it was found in", () => {
  it("matches the component directory when the file and the directory are spelled differently", async () => {
    const { real, link } = await project();
    const file = path.join(real, "components", "admin", "UserCard.vue");
    // components/admin/UserCard.vue under the components directory is AdminUserCard; the basename fallback is UserCard.
    expect(inferComponentName(real, file, [path.join(link, "components")])).toBe("AdminUserCard");
    expect(inferComponentName(real, file, [path.join(real, "components")])).toBe("AdminUserCard");
  });

  it("names the app root's own app.vue App", async () => {
    const { real, link } = await project();
    expect(inferComponentName(link, path.join(real, "app.vue"))).toBe("App");
  });
});

describe("the generated imports.d.ts points at the app root from the directory it lands in", () => {
  it("writes the same relative root whichever spelling the build was given", async () => {
    const { real, link } = await project();
    const template = 'import type {} from "%%TYPES_ROOT%%/runtime";\n';
    const fromReal = importsDtsForLocation(template, path.join(real, ".resux", "types"), real);
    const fromLink = importsDtsForLocation(template, path.join(real, ".resux", "types"), link);
    expect(fromReal).toBe('import type {} from "../../runtime";\n');
    expect(fromLink).toBe(fromReal);
  });
});
