import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildPage(name: string, template: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, type: "module" }));
  await writeFile(path.join(root, "pages/index.vue"), `<template>${template}</template>`);
  await buildProject(root);
  return root;
}

function warnings(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((call) => String(call[0])).join("\n");
}

it("warns once when a ResuxIcon has no name, and still builds", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("icon-nameless", "<main><ResuxIcon /></main>");
  const output = warnings(warn);
  expect(output).toContain('<ResuxIcon> has no "name", so it renders the placeholder icon');
  expect(output.match(/has no "name"/g)).toHaveLength(1);
  // A warning that says what is wrong and not what to write leaves the reader to guess. This one names both forms.
  expect(output).toContain('<ResuxIcon name="lucide:check" />');
  expect(output).toContain(':name="iconName"');
});

it("stays quiet when the name arrives through a binding", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("icon-bound", '<main><ResuxIcon :name="iconName" /></main>');
  expect(warnings(warn)).not.toContain('has no "name"');
});

it("stays quiet when the icon has a name", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("icon-named", '<main><ResuxIcon name="check" /></main>');
  expect(warnings(warn)).not.toContain('has no "name"');
});

it("does not repeat the warning for the same source location across builds", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const root = await buildPage("icon-repeat", "<main><ResuxIcon /></main>");
  await buildProject(root);
  expect(warnings(warn).match(/has no "name"/g)).toHaveLength(1);
});

it("warns when a static icon name cannot resolve in an app with no icons config", async () => {
  // The apps most likely to name an icon that does not exist are the ones that never configured a collection, and an
  // early return on a missing icons config meant they were the only ones told nothing: the build stayed green and the
  // page shipped the placeholder icon.
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("icon-unresolvable-no-config", '<main><ResuxIcon name="nope:nothing" /></main>');
  const output = warnings(warn);
  expect(output).toContain('icon "nope:nothing" could not be resolved');
  expect(output).toContain("renders the placeholder icon");
});

it("stays quiet for a name the static registry resolves without an icons config", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await buildPage("icon-resolvable-no-config", '<main><ResuxIcon name="hamburger" /></main>');
  expect(warnings(warn)).not.toContain("could not be resolved");
});
