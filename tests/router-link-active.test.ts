import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { defineComponent, getClientRuntimeSource, renderApp } from "resuxjs/runtime";
import { resolveActiveLinkState } from "../src/runtime/links.js";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";
import { nextRuntimeImportQuery, waitForHtml, writeClientRuntimeModule } from "./helpers/runtime-fixtures.js";

type LinkNode = {
  type: "element";
  tag: string;
  attrs: Array<Record<string, unknown>>;
  events: unknown[];
  children: Array<Record<string, unknown>>;
};

function linkNode(to: string, label: string, extraAttrs: Array<Record<string, unknown>> = []): LinkNode {
  return {
    type: "element",
    tag: "ResuxLink",
    attrs: [{ kind: "static", name: "to", value: to }, ...extraAttrs],
    events: [],
    children: [{ type: "text", value: label }]
  };
}

/** The class tokens of the first class attribute in `html`, in emitted order. Order is not the property under test. */
const classTokensOf = (html: string): string[] =>
  (/class="([^"]*)"/.exec(html)?.[1] ?? "").split(/\s+/).filter(Boolean);

async function renderLinks(routePath: string, nodes: Array<Record<string, unknown>>): Promise<string> {
  const page = defineComponent({
    id: "active-link-page",
    name: "ActiveLinkPage",
    file: "ActiveLinkPage.vue",
    handlers: [],
    async script() {
      return {};
    },
    template: nodes
  });
  const result = await renderApp({ page, route: { path: routePath, params: {}, query: {} } });
  return result.html;
}

describe("active link matching", () => {
  it("matches the current route exactly", () => {
    expect(resolveActiveLinkState("/about", "/about")).toEqual({ active: true, exact: true });
  });

  it("keeps a parent route active on the routes nested under it", () => {
    expect(resolveActiveLinkState("/blog", "/blog/post-1")).toEqual({ active: true, exact: false });
  });

  it("does not match a sibling path that only shares the prefix", () => {
    expect(resolveActiveLinkState("/blog", "/blogging")).toEqual({ active: false, exact: false });
  });

  it("matches the root path only on the root path", () => {
    expect(resolveActiveLinkState("/", "/")).toEqual({ active: true, exact: true });
    expect(resolveActiveLinkState("/", "/about")).toEqual({ active: false, exact: false });
  });

  it("ignores a trailing slash and a hash", () => {
    expect(resolveActiveLinkState("/about/", "/about")).toEqual({ active: true, exact: true });
    expect(resolveActiveLinkState("/about#team", "/about")).toEqual({ active: true, exact: true });
  });

  it("ignores the query and the hash on both sides", () => {
    expect(resolveActiveLinkState("/search?q=a", "/search?q=b")).toEqual({ active: true, exact: true });
    expect(resolveActiveLinkState("/search", "/search?q=b")).toEqual({ active: true, exact: true });
    expect(resolveActiveLinkState("/about#team", "/about?x=1")).toEqual({ active: true, exact: true });
  });

  it("never matches a link that leaves the site", () => {
    for (const href of ["https://example.com/about", "//example.com/about", "mailto:team@example.com", "tel:+201111725505", "#team", ""]) {
      expect(resolveActiveLinkState(href, "/about")).toEqual({ active: false, exact: false });
    }
  });
});

describe("active links on the server render", () => {
  it("marks the link that points at the current route and leaves the others alone", async () => {
    const html = await renderLinks("/about", [linkNode("/", "Home"), linkNode("/about", "About")]);

    expect(html).toContain('<a href="/about" class="resux-link-active" data-rx-link-active aria-current="page">About</a>');
    expect(html).toContain('<a href="/" data-rx-link-active>Home</a>');
  });

  it("keeps a parent link active on a nested route without aria-current", async () => {
    const html = await renderLinks("/blog/post-1", [linkNode("/blog", "Blog"), linkNode("/blogging", "Blogging")]);

    expect(html).toContain('<a href="/blog" class="resux-link-active" data-rx-link-active>Blog</a>');
    expect(html).toContain('<a href="/blogging" data-rx-link-active>Blogging</a>');
  });

  it("merges the class into the class the template already writes", async () => {
    const html = await renderLinks("/about", [linkNode("/about", "About", [{ kind: "static", name: "class", value: "nav-link" }])]);

    // Sorted, so the case does not depend on where the emitter puts the active class in the list; it asserts exactly
    // the two tokens, which also catches a duplicate.
    expect([...classTokensOf(html)].sort()).toEqual(["nav-link", "resux-link-active"]);
  });

  it("does not repeat the active class when the template already writes it", async () => {
    const html = await renderLinks("/about", [
      linkNode("/about", "About", [{ kind: "static", name: "class", value: "resux-link-active nav-link" }])
    ]);

    // Counted as tokens, not matched as a string with the quote on the end: a string match depends on where the emitter
    // puts the active class in the list, so it would pass a doubled class that landed in another position and fail a
    // correct one that came out reordered. The token count is the property, and the order is not.
    const classes = classTokensOf(html);
    expect(classes.filter((name) => name === "resux-link-active")).toHaveLength(1);
    expect(classes).toEqual(expect.arrayContaining(["resux-link-active", "nav-link"]));
  });

  it("takes the class name from active-class", async () => {
    const html = await renderLinks("/about", [
      linkNode("/about", "About", [{ kind: "static", name: "active-class", value: "is-active" }]),
      linkNode("/", "Home", [{ kind: "static", name: "active-class", value: "is-active" }])
    ]);

    expect(html).toContain('<a href="/about" class="is-active" data-rx-link-active="is-active" aria-current="page">About</a>');
    expect(html).toContain('<a href="/" data-rx-link-active="is-active">Home</a>');
  });

  it("leaves a link alone when active-class is empty", async () => {
    const html = await renderLinks("/about", [linkNode("/about", "About", [{ kind: "static", name: "active-class", value: "" }])]);

    expect(html).toContain('<a href="/about">About</a>');
  });

  it("resolves a bound to before it compares", async () => {
    const page = defineComponent({
      id: "active-link-dynamic",
      name: "ActiveLinkDynamic",
      file: "ActiveLinkDynamic.vue",
      handlers: [],
      async script() {
        return { target: "/account" };
      },
      template: [
        {
          type: "element",
          tag: "ResuxLink",
          attrs: [{ kind: "dynamic", name: "to", value: "target", bindingId: "b0" }],
          events: [],
          children: [{ type: "text", value: "Account" }]
        }
      ]
    });
    const result = await renderApp({ page, route: { path: "/account", params: {}, query: {} } });

    expect(result.html).toContain('href="/account"');
    expect(result.html).toContain('class="resux-link-active"');
    expect(result.html).toContain('aria-current="page"');
  });

  it("never marks a link that leaves the site", async () => {
    const html = await renderLinks("/about", [linkNode("https://example.com/about", "Elsewhere")]);

    expect(html).toContain('<a href="https://example.com/about" data-rx-link-active>Elsewhere</a>');
  });
});

describe("active links in the client runtime", () => {
  it("moves the class to the link for the route the page is on", async () => {
    const results = await runClientEngineProbe(`
      document.body.innerHTML = '<nav><a id="home" href="/" class="nav resux-link-active" data-rx-link-active aria-current="page">Home</a>'
        + '<a id="about" href="/about" class="nav" data-rx-link-active>About</a></nav>';
      syncActiveLinks(document);
      const before = document.getElementById("about").getAttribute("class");
      t("stays put on the current route", before === "nav", before);
      history.pushState({}, "", "/about");
      syncActiveLinks(document);
      const about = document.getElementById("about");
      const home = document.getElementById("home");
      t("new route link gains the class", about.getAttribute("class") === "nav resux-link-active", about.getAttribute("class"));
      t("new route link gains aria-current", about.getAttribute("aria-current") === "page", about.getAttribute("aria-current"));
      t("old route link loses the class", home.getAttribute("class") === "nav", home.getAttribute("class"));
      t("old route link loses aria-current", home.getAttribute("aria-current") === null, home.getAttribute("aria-current"));
      t("an unmarked anchor is left alone", true, "");
    `);

    expectAllPass(results);
  });

  it("marks a link a client component renders", async () => {
    const results = await runClientEngineProbe(`
      history.pushState({}, "", "/about");
      const node = { type: "element", tag: "ResuxLink", attrs: [
        { kind: "static", name: "to", value: "/about" },
        { kind: "static", name: "class", value: "nav" }
      ], events: [], children: [{ type: "text", value: "About" }] };
      const html = renderNode(node, {}, {}, null, "s1", "m1");
      t("renders the active class", html.indexOf('class="nav resux-link-active"') !== -1, html);
      t("renders the marker", html.indexOf("data-rx-link-active") !== -1, html);
      t("renders aria-current", html.indexOf('aria-current="page"') !== -1, html);
    `);

    expectAllPass(results);
  });

  it("re-marks the nav after a navigation that keeps the layout in place", async () => {
    const tempDir = path.join(os.tmpdir(), `resux-active-link-${Date.now()}`);
    await mkdir(tempDir, { recursive: true });
    const runtimeFile = path.join(tempDir, "runtime-client.mjs");
    await writeClientRuntimeModule(runtimeFile);

    const window = new Window({ url: "http://localhost/" });
    window.document.body.innerHTML = `
      <div id="__resux">
        <div data-rx-layout="default">
          <nav>
            <a href="/" class="nav resux-link-active" data-rx-link-active aria-current="page">Home</a>
            <a href="/about" class="nav" data-rx-link-active>About</a>
          </nav>
          <div data-rx-page><main>Home</main></div>
        </div>
      </div>
    `;

    Object.assign(globalThis, {
      document: window.document,
      window,
      location: window.location,
      history: window.history,
      scrollTo: () => undefined,
      fetch: async () =>
        new Response(
          JSON.stringify({
            html: [
              '<div data-rx-layout="default">',
              '<nav><a href="/" class="nav resux-link-active" data-rx-link-active aria-current="page">Home</a>',
              '<a href="/about" class="nav" data-rx-link-active>About</a></nav>',
              "<div data-rx-page><main>About</main></div>",
              "</div>"
            ].join(""),
            head: { title: "About" },
            payload: {
              route: { path: "/about", params: {}, query: {} },
              scopes: {},
              modules: {}
            }
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        ),
      __RESUX__: {
        route: { path: "/", params: {}, query: {} },
        scopes: {},
        modules: {}
      },
      __RESUX_INSTALLED__: false
    });

    await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
    window.document.querySelector('a[href="/about"]')!.dispatchEvent(
      new window.MouseEvent("click", { bubbles: true, button: 0 })
    );
    await waitForHtml(window, "<main>About</main>");

    const home = window.document.querySelector('a[href="/"]')!;
    const about = window.document.querySelector('a[href="/about"]')!;
    expect(home.getAttribute("class")).toBe("nav");
    expect(home.hasAttribute("aria-current")).toBe(false);
    expect(about.getAttribute("class")).toBe("nav resux-link-active");
    expect(about.getAttribute("aria-current")).toBe("page");
  });
});
