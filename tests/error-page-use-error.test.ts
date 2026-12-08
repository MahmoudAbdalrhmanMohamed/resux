import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, useError, type ComponentDefinition, type ResuxError } from "resuxjs/runtime";

// guide/app-shell-errors.md tells an error page to read the error it is rendered for with useError(). The page is
// rendered with the error, so useError() has to return it for the whole render - server and browser.
const page: ComponentDefinition = defineComponent({
  id: "m-error-page",
  name: "ErrorPage",
  file: "error.vue",
  handlers: [],
  async script() { return {}; },
  template: [{ type: "element", tag: "main", attrs: [], events: [], children: [] }],
});

const notFound = {
  statusCode: 404,
  statusMessage: "Not Found",
  message: "Page not found",
  name: "Error",
} as ResuxError;

describe("useError() during an error render", () => {
  it("returns the error the page is rendered for", async () => {
    let seen: ResuxError | null = null;
    await renderApp({
      page,
      route: { path: "/404", params: {}, query: {} },
      error: notFound,
      plugins: [() => { seen = useError().value; }],
    });
    expect(seen?.statusCode).toBe(404);
    expect(seen?.message).toBe("Page not found");
  });

  it("stays empty on a normal page render", async () => {
    let seen: ResuxError | null | undefined = undefined;
    await renderApp({
      page,
      route: { path: "/", params: {}, query: {} },
      plugins: [() => { seen = useError().value; }],
    });
    expect(seen).toBeNull();
  });

  it("carries the error in the client payload so the browser has it too", async () => {
    const result = await renderApp({
      page,
      route: { path: "/404", params: {}, query: {} },
      error: notFound,
    });
    expect(result.payload.error?.statusCode).toBe(404);
  });
});
