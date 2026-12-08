import { describe, expect, it } from "vitest";
import {
  defineComponent,
  renderApp,
  useRequestHeaders,
  type ComponentDefinition,
} from "resuxjs/runtime";

// A page's server-side data has to be able to read the incoming request: the first paint of a page that depends on a
// cookie (a cart, a session, a locale) has to come from the server, because a global's factory never seeds a fresh
// load and a client write only appears once the scope resumes.

const pageReadingHeaders = (include?: string[]): ComponentDefinition => defineComponent({
  id: "m-request-headers",
  name: "RequestHeadersPage",
  file: "RequestHeadersPage.vue",
  handlers: [],
  async script(ctx) {
    const headers = useRequestHeaders(include);
    return {
      cookie: ctx.ref(headers.cookie ?? "no-cookie"),
      agent: ctx.ref(headers["user-agent"] ?? "no-agent"),
    };
  },
  template: [
    { type: "interpolation", expression: "cookie.value", bindingId: "b0" },
    { type: "interpolation", expression: "agent.value", bindingId: "b1" },
  ],
});

describe("useRequestHeaders in a page's server-side data", () => {
  it("reads the request's cookie during SSR", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(),
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { cookie: "nun-cart=abc123", "user-agent": "curl/8.5.0" },
    });
    expect(result.html).toContain("nun-cart=abc123");
    expect(result.html).toContain("curl/8.5.0");
  });

  it("narrows the result to the header names asked for", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(["cookie"]),
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { cookie: "nun-cart=abc123", "user-agent": "curl/8.5.0" },
    });
    expect(result.html).toContain("nun-cart=abc123");
    expect(result.html).toContain("no-agent");
    expect(result.html).not.toContain("curl/8.5.0");
  });

  it("lowercases the names it is given, the way a request carries them", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(),
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { Cookie: "nun-cart=abc123", "User-Agent": "curl/8.5.0" },
    });
    expect(result.html).toContain("nun-cart=abc123");
    expect(result.html).toContain("curl/8.5.0");
  });

  it("is empty for a render with no request behind it", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(),
      route: { path: "/query", params: {}, query: {} },
    });
    expect(result.html).toContain("no-cookie");
    expect(result.html).toContain("no-agent");
  });

  it("still throws outside a setup, with the message the other composables give", () => {
    expect(() => useRequestHeaders()).toThrow(/only available while executing a Resux component setup/);
  });
  it("joins a repeated header the way Node delivers it", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(),
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { cookie: ["a=1", "b=2"] as unknown as string },
    });
    expect(result.html).toContain("a=1, b=2");
  });

  it("folds the case of the names it is asked to keep", async () => {
    const result = await renderApp({
      page: pageReadingHeaders(["Cookie"]),
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { cookie: "nun-cart=abc123", "user-agent": "curl/8.5.0" },
    });
    expect(result.html).toContain("nun-cart=abc123");
    expect(result.html).toContain("no-agent");
  });

  it("keeps the header map out of the payload and out of the HTML the page did not render", async () => {
    const page = defineComponent({
      id: "m-request-headers-silent",
      name: "SilentHeadersPage",
      file: "SilentHeadersPage.vue",
      handlers: [],
      async script(ctx) {
        const headers = useRequestHeaders();
        return { count: ctx.ref(Object.keys(headers).length) };
      },
      template: [{ type: "text", value: "ok" }],
    });
    const result = await renderApp({
      page,
      route: { path: "/query", params: {}, query: {} },
      requestHeaders: { cookie: "nun-cart=abc123", authorization: "Bearer secret-token" },
    });
    const payload = JSON.stringify(result.payload);
    expect(payload).not.toContain("abc123");
    expect(payload).not.toContain("secret-token");
    expect(result.html).not.toContain("abc123");
    expect(result.html).not.toContain("secret-token");
  });

  it("reads the headers on an error page too", async () => {
    const errorPage = defineComponent({
      id: "m-request-headers-error",
      name: "ErrorHeadersPage",
      file: "ErrorHeadersPage.vue",
      handlers: [],
      async script(ctx) {
        const headers = useRequestHeaders(["cookie"]);
        return { cookie: ctx.ref(headers.cookie ?? "no-cookie") };
      },
      template: [{ type: "interpolation", expression: "cookie.value", bindingId: "b0" }],
    });
    const result = await renderApp({
      page: errorPage,
      error: { statusCode: 404, statusMessage: "Page not found" },
      route: { path: "/404", params: {}, query: {} },
      requestHeaders: { cookie: "nun-cart=abc123" },
    });
    expect(result.html).toContain("nun-cart=abc123");
  });
});
