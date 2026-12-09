import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition, type RenderResult } from "resuxjs/runtime";

// A page can set resumeAtLoad and have no client code to act on it. Before this test the marker shipped and the page
// silently never resumed; now the marker is left out and the opt-in is reported. The report is a warning in a
// production build and an error in development, and it names the route.

const plainTemplate = [{
  type: "element",
  tag: "main",
  attrs: [],
  events: [],
  children: [{ type: "text", value: "cart" }],
}];

const clickTemplate = [{
  type: "element",
  tag: "main",
  attrs: [],
  events: [],
  children: [{
    type: "element",
    tag: "button",
    attrs: [{ kind: "static", name: "id", value: "probe" }],
    events: [{ name: "click", handler: "probe", modifiers: [] }],
    children: [{ type: "text", value: "Probe" }],
  }],
}];

function component(template: unknown, handlers: string[] = []): ComponentDefinition {
  return defineComponent({
    id: "cart-page",
    name: "CartPage",
    file: "cart.vue",
    handlers,
    async script() {
      return {};
    },
    template: template as never,
  });
}

function appShell(): ComponentDefinition {
  return defineComponent({
    id: "app",
    name: "App",
    file: "app.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: [{ type: "element", tag: "ResuxPage", attrs: [], events: [], children: [] }] as never,
  });
}

async function documentHtml(page: ComponentDefinition, pageMeta: Record<string, unknown>): Promise<string> {
  const rendered = await renderApp({
    app: appShell(),
    page,
    pageMeta,
    route: { path: "/cart", params: {}, query: {} },
    components: { CartPage: page },
  });
  return renderDocument(rendered, "Cart");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a marked page with no client code to resume with", () => {
  it("leaves the marker out of the HTML and names the route", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const html = await documentHtml(component(plainTemplate), { resumeAtLoad: true });

    expect(html).not.toContain("data-rx-resume-at-load");
    const report = error.mock.calls.length ? String(error.mock.calls[0][0]) : String(warn.mock.calls[0]?.[0] ?? "");
    expect(report).toContain("/cart");
    expect(report).toContain("resumeAtLoad");
    expect(report).toContain("1.9");
  }, 30000);

  it("keeps the marker when the page does have client code to resume with", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const html = await documentHtml(component(clickTemplate, ["probe"]), { resumeAtLoad: true });

    expect(html).toContain('data-rx-resume-at-load="true"');
    expect(error).not.toHaveBeenCalled();
  }, 30000);
});

describe("the marker is matched on the page root, not as bare text", () => {
  it("serves a page that documents the flag without altering the text", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const documented = 'write <span data-rx-resume-at-load="true"> to opt in';
    const page = defineComponent({
      id: "docs-page",
      name: "DocsPage",
      file: "docs.vue",
      handlers: [],
      async script() {
        return {};
      },
      template: [{
        type: "element",
        tag: "main",
        attrs: [],
        events: [],
        children: [{ type: "element", tag: "p", attrs: [], events: [], children: [{ type: "text", value: documented }] }],
      }] as never,
    });

    const html = await documentHtml(page, {});

    expect(html).toContain('write &lt;span data-rx-resume-at-load="true"&gt; to opt in');
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  }, 30000);
});

describe("the opt-in is detected whatever order its attributes are written in", () => {
  it("gates the bootstrap for a root span written marker-first", () => {
    const reversed = '<span data-rx-resume-at-load="true" data-rx-page=""><button data-rx-on-click="go">go</button></span>';
    const html = renderDocument(
      { html: reversed, payload: { route: { path: "/cart" }, pageMeta: {}, config: {} }, head: {}, teleports: {} } as unknown as RenderResult,
      "Cart",
    );

    expect(html).toContain('document.addEventListener("DOMContentLoaded",boot');
  }, 30000);

  it("strips the marker and reports it for a root span written marker-first with no client work", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const reversed = '<span data-rx-resume-at-load="true" data-rx-page=""><p>cart</p></span>';
    const html = renderDocument(
      { html: reversed, payload: { route: { path: "/cart-reversed" }, pageMeta: {}, config: {} }, head: {}, teleports: {} } as unknown as RenderResult,
      "Cart",
    );

    expect(html).not.toContain("data-rx-resume-at-load");
    expect(error).toHaveBeenCalled();
  }, 30000);
});
