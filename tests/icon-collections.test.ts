import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bundleConfiguredCollectionIcons,
  collectStaticIconNames,
} from "../src/icons/collection-bundle.js";
import { getStaticIcon } from "../src/icons/registry.js";
import type { ResuxIconsConfig } from "../src/icons/types.js";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1H0z"/></svg>';

describe("collectStaticIconNames", () => {
  it("reads a static name off each icon tag form", () => {
    const source = [
      '<ResuxIcon name="mdi:home" />',
      "<Icon name='mdi:close' />",
      '<NuxtIcon name="mdi:search" />',
      '<Icon name="mdi:user"></Icon>',
    ].join("\n");
    expect(collectStaticIconNames(source)).toEqual(["mdi:home", "mdi:close", "mdi:search", "mdi:user"]);
  });

  it("reports nothing for a name that arrives through a binding", () => {
    expect(collectStaticIconNames('<Icon :name="iconName" />')).toEqual([]);
    expect(collectStaticIconNames("<Icon :name=\"`${prefix}:home`\" />")).toEqual([]);
  });
});

const createdRoots: string[] = [];

async function appWithTemplates(sources: string[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "resux-icon-collections-"));
  createdRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await Promise.all(
    sources.map((source, index) => writeFile(path.join(root, "pages", `page-${index}.vue`), source)),
  );
  return root;
}

describe("bundleConfiguredCollectionIcons", () => {
  let appRoot = "";

  beforeAll(async () => {
    appRoot = await appWithTemplates([
      ['<template>', '  <Icon name="zzcfg:home" />', '  <Icon name="zzother:home" />', '  <Icon :name="dynamic" />', '</template>'].join("\n"),
    ]);
  });

  afterAll(async () => {
    await Promise.all(createdRoots.map((root) => rm(root, { recursive: true, force: true })));
  });

  it("fetches and registers an icon in a configured collection, and leaves the others alone", async () => {
    const fetched: string[] = [];
    await bundleConfiguredCollectionIcons(appRoot, { collections: ["zzcfg"] } as ResuxIconsConfig, {
      fetchIcon: async (name) => {
        fetched.push(name);
        return SVG;
      },
    });
    expect(fetched).toEqual(["zzcfg:home"]);
    expect(getStaticIcon("zzcfg:home")).toBeTruthy();
    // The collection nobody configured keeps today's behaviour: no fetch, no build failure.
    expect(getStaticIcon("zzother:home")).toBeUndefined();
  });

  it("fails the build when a configured collection's icon cannot be resolved, naming it", async () => {
    const root = await appWithTemplates(['<template><Icon name="zzbroken:home" /></template>']);
    await expect(
      bundleConfiguredCollectionIcons(root, { collections: ["zzbroken"] } as ResuxIconsConfig, async () => null),
    ).rejects.toThrow(/zzbroken/);
  });

  it("says which package would have resolved the icon offline", async () => {
    const root = await appWithTemplates(['<template><Icon name="zzoffline:home" /></template>']);
    await expect(
      bundleConfiguredCollectionIcons(root, { collections: ["zzoffline"] } as ResuxIconsConfig, async () => null),
    ).rejects.toThrow(/@iconify-json\/zzoffline/);
  });

  it("does nothing when the config names no collection", async () => {
    const fetched: string[] = [];
    await bundleConfiguredCollectionIcons(appRoot, {} as ResuxIconsConfig, {
      fetchIcon: async (name) => {
        fetched.push(name);
        return SVG;
      },
    });
    expect(fetched).toEqual([]);
  });
});
