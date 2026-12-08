import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, useError, type ComponentDefinition } from "resuxjs/runtime";

// A component's template reads the props it declares. A setup binding with the same name as an undeclared prop wins, so a
// development render warns about the collision - that is the shape that made useError() in an error page read nothing.
const shadowingPage: ComponentDefinition = defineComponent({
  id: "m-shadow-page",
  name: "ShadowPage",
  file: "ShadowPage.vue",
  declaredProps: [],
  handlers: [],
  async script() {
    return { error: useError() };
  },
  template: [{ type: "element", tag: "main", attrs: [], events: [], children: [] }],
});

const declaredPage: ComponentDefinition = defineComponent({
  id: "m-declared-page",
  name: "DeclaredPage",
  file: "DeclaredPage.vue",
  declaredProps: ["error"],
  handlers: [],
  async script() {
    return { error: useError() };
  },
  template: [{ type: "element", tag: "main", attrs: [], events: [], children: [] }],
});

const quietPage: ComponentDefinition = defineComponent({
  id: "m-quiet-page",
  name: "QuietPage",
  file: "QuietPage.vue",
  declaredProps: [],
  handlers: [],
  async script() {
    return { count: 1 };
  },
  template: [{ type: "element", tag: "main", attrs: [], events: [], children: [] }],
});

const props = { error: { statusCode: 404, message: "Page not found", name: "Error" } };
const warnings = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("[resux] <"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("development warning for a setup binding shadowed by an undeclared prop", () => {
  it("warns once for the colliding name and stays quiet on the next render", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const render = () =>
      renderApp({
        page: shadowingPage,
        pageProps: props,
        route: { path: "/404", params: {}, query: {} },
        dev: true,
      });

    await render();
    const first = warnings(spy);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("ShadowPage");
    expect(first[0]).toContain('"error"');

    await render();
    expect(warnings(spy)).toHaveLength(1);
  });

  it("does not warn when the prop is declared", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderApp({
      page: declaredPage,
      pageProps: props,
      route: { path: "/404", params: {}, query: {} },
      dev: true,
    });
    expect(warnings(spy)).toHaveLength(0);
  });

  it("does not warn for a page whose setup binding has nothing to do with its props", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderApp({
      page: quietPage,
      pageProps: {},
      route: { path: "/", params: {}, query: {} },
      dev: true,
    });
    expect(warnings(spy)).toHaveLength(0);
  });

  it("stays silent on a production render", async () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await renderApp({
      page: shadowingPage,
      pageProps: props,
      route: { path: "/404", params: {}, query: {} },
    });
    expect(warnings(spy)).toHaveLength(0);
  });
});
