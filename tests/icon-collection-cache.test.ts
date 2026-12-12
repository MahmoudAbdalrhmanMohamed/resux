import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bundleConfiguredCollectionIcons } from "../src/icons/collection-bundle.js";
import { getStaticIcon } from "../src/icons/registry.js";
import type { ResuxIconsConfig } from "../src/icons/types.js";

// Every build fetched every configured icon again, one request at a time at about 125 ms each, from a map that dies with
// the process: a page of thirty icons paid four seconds and needed the network on every build. The cache lives under the
// build output and is keyed by collection and name, and deleting the directory is the whole reset.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1H0z"/></svg>';
const roots: string[] = [];

afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(iconName: string): Promise<{ appRoot: string; cacheDir: string }> {
  const appRoot = await mkdtemp(path.join(tmpdir(), "resux-icon-cache-"));
  roots.push(appRoot);
  await mkdir(path.join(appRoot, "pages"), { recursive: true });
  await writeFile(path.join(appRoot, "pages", "index.vue"), `<template><Icon name="${iconName}" /></template>`);
  return { appRoot, cacheDir: path.join(appRoot, ".resux", "icons-cache") };
}

describe("icons fetched at build time are cached on disk", () => {
  it("fetches once and serves the second build from the cache", async () => {
    const { appRoot, cacheDir } = await fixture("zzcache:home");
    const first: string[] = [];
    await bundleConfiguredCollectionIcons(appRoot, { collections: ["zzcache"] } as ResuxIconsConfig, {
      cacheDir,
      fetchIcon: async (name) => {
        first.push(name);
        return SVG;
      },
    });
    expect(first).toEqual(["zzcache:home"]);

    const second: string[] = [];
    await bundleConfiguredCollectionIcons(appRoot, { collections: ["zzcache"] } as ResuxIconsConfig, {
      cacheDir,
      fetchIcon: async (name) => {
        second.push(name);
        return SVG;
      },
    });
    // The second build reads the icon from the cache, so the network is never asked again for it.
    expect(second).toEqual([]);
    expect(getStaticIcon("zzcache:home")).toBeTruthy();
  });

  it("keys the cache by collection and name, so two collections do not collide", async () => {
    const { appRoot, cacheDir } = await fixture("zzone:home");
    await writeFile(path.join(appRoot, "pages", "second.vue"), '<template><Icon name="zztwo:home" /></template>');
    const fetched: string[] = [];
    await bundleConfiguredCollectionIcons(appRoot, { collections: ["zzone", "zztwo"] } as ResuxIconsConfig, {
      cacheDir,
      fetchIcon: async (name) => {
        fetched.push(name);
        return SVG;
      },
    });
    expect(fetched.sort()).toEqual(["zzone:home", "zztwo:home"]);
    const collections = await readdir(cacheDir);
    expect(collections.sort()).toEqual(["zzone", "zztwo"]);
  });

  it("keeps the fetched icon on disk, so a later process does not need the network for it", async () => {
    const { appRoot, cacheDir } = await fixture("zzdisk:home");
    await bundleConfiguredCollectionIcons(appRoot, { collections: ["zzdisk"] } as ResuxIconsConfig, {
      cacheDir,
      fetchIcon: async () => SVG,
    });
    const written = await readFile(path.join(cacheDir, "zzdisk", "home.json"), "utf8");
    expect(JSON.parse(written)).toBe(SVG);
  });
});
