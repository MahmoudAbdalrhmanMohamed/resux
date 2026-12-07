import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

// <KeepAlive> and <Suspense> are Vue built-ins with no Resux implementation: the runtime has no cache, no fallback
// slot and no boundary for them, so a page that used one built fine and then answered 500 "Unknown component" at
// request time. The compiler refuses them instead.

function compile(template: string) {
  return compileVueSource(`<template>${template}</template>`, { file: "/tmp/Unsupported.vue", id: "u", name: "Unsupported" });
}

describe("Vue built-ins Resux does not implement", () => {
  it("refuses <KeepAlive> at compile time", () => {
    expect(() => compile(`<KeepAlive><p>Kept</p></KeepAlive>`)).toThrow(/<KeepAlive> is a Vue built-in that Resux does not implement/);
  });

  it("refuses <Suspense> at compile time", () => {
    expect(() => compile(`<Suspense><p>Suspended</p></Suspense>`)).toThrow(/<Suspense> is a Vue built-in that Resux does not implement/);
  });

  it("points at the file and line", () => {
    expect(() => compile(`<div>\n  <Suspense><p>x</p></Suspense>\n</div>`)).toThrow(/Unsupported\.vue:2/);
  });

  it("still compiles the built-ins Resux does implement", () => {
    expect(() => compile(`<Transition name="fade"><p>x</p></Transition>`)).not.toThrow();
    expect(() => compile(`<Teleport to="#x"><p>x</p></Teleport>`)).not.toThrow();
  });
});
