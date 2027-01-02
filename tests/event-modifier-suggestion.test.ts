import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

// An unknown event modifier stops the build. The only thing left to improve is how quickly the person sees the fix: a
// capital in the wrong place or a doubled letter is the whole population of these mistakes, and the error names the
// supported modifier that was meant.

function compileFailure(modifier: string): string {
  try {
    compileVueSource(`<template><button @keydown.${modifier}="go()">x</button></template>`, { file: "T.vue", id: "t", name: "T" });
  } catch (error) {
    return String((error as Error).message);
  }
  return "";
}

describe("an unknown event modifier names the one that was meant", () => {
  it("suggests the same name in the right case", () => {
    expect(compileFailure("Enter")).toContain('Did you mean ".enter"?');
  });

  it("suggests the name one edit away", () => {
    expect(compileFailure("preven")).toContain('Did you mean ".prevent"?');
    expect(compileFailure("stopp")).toContain('Did you mean ".stop"?');
    expect(compileFailure("entr")).toContain('Did you mean ".enter"?');
  });

  it("says nothing when nothing is close", () => {
    const message = compileFailure("zzz");
    expect(message).toContain('Event modifier ".zzz" is not supported');
    expect(message).not.toContain("Did you mean");
  });
});
