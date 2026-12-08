import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, renderApp, useClientPackage, type ComponentDefinition } from "resuxjs/runtime";

const originalWindow = globalThis.window;
const originalDocument = globalThis.document;
const originalLocation = globalThis.location;

afterEach(() => {
  const restore = (key: "window" | "document" | "location", original: unknown) => {
    if (original === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      (globalThis as Record<string, unknown>)[key] = original;
    }
  };
  restore("window", originalWindow);
  restore("document", originalDocument);
  restore("location", originalLocation);
});

function probePage(): ComponentDefinition {
  return defineComponent({
    id: "m-pkg-probe",
    name: "PkgProbe",
    file: "PkgProbe.vue",
    handlers: [],
    async script() {
      await useClientPackage("swiper");
      return {};
    },
    template: [],
  });
}

function installClientRuntime(): void {
  const window = new Window({ url: "https://example.com/" });
  Object.assign(globalThis, { window, document: window.document, location: window.location });
}

describe("package mode reported by useClientPackage", () => {
  it("reports a configured serverOnly package as serverOnly, not as a missing install", async () => {
    installClientRuntime();
    await expect(renderApp({
      page: probePage(),
      route: { path: "/", params: {}, query: {} },
      runtimeConfig: { public: { packages: { serverOnly: ["swiper"] } } },
    })).rejects.toThrow(/marked serverOnly/);
  });

  it("still reports a genuinely missing package as a missing install", async () => {
    installClientRuntime();
    await expect(renderApp({
      page: probePage(),
      route: { path: "/", params: {}, query: {} },
      runtimeConfig: { public: { packages: {} } },
    })).rejects.toThrow(/Run "npm install swiper"/);
  });
});
