import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A language switcher is the one link a visitor cannot reach by guessing: the URL of the other locale depends on the
// strategy ("/ar" under prefix_except_default, "/en/ar"? never, "/ar" prefixed under "prefix", and the default locale
// unprefixed only in the first). A site that builds it with string concatenation gets one of those wrong. The module
// answers the question itself, so the component that uses that answer belongs to the module - and it has to work
// before any client JavaScript arrives, because a switcher that appears only after hydration is a switcher a crawler
// and a reader without JavaScript never see.

const pageSource = `<template>
  <main>
    <LocaleSwitcher />
  </main>
</template>`;

const labelledPageSource = `<template>
  <main>
    <LocaleSwitcher label="Choose a language" />
  </main>
</template>`;

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

let origin = "";

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-locale-switcher-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "locale-switcher", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), pageSource);
  await writeFile(path.join(root, "pages", "services.vue"), pageSource);
  await writeFile(path.join(root, "pages", "labelled.vue"), labelledPageSource);
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({
  modules: ["resuxjs/i18n"],
  i18n: {
    defaultLocale: "en",
    fallbackLocale: "en",
    strategy: "prefix_except_default",
    locales: [
      { code: "en", name: "English", dir: "ltr" },
      { code: "ar", name: "العربية", dir: "rtl" }
    ],
    messages: { en: {}, ar: {} }
  }
})`,
    "utf8",
  );
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 180000);

async function switcherHtml(route: string): Promise<string> {
  const response = await fetch(`${origin}${route}`);
  expect(response.status).toBe(200);
  const html = await response.text();
  const start = html.indexOf("resux-locale-switcher");
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</nav>", start) + "</nav>".length);
}

describe("the locale switcher", () => {
  it("links to the other locale from the unprefixed default locale's home page", async () => {
    const nav = await switcherHtml("/");
    expect(nav).toContain('href="/ar"');
    expect(nav).toContain('href="/"');
    expect(nav).toContain('aria-current="true"');
  });

  it("keeps the path when the route is nested", async () => {
    const nav = await switcherHtml("/services");
    expect(nav).toContain('href="/ar/services"');
    expect(nav).toContain('href="/services"');
  });

  it("links back to the unprefixed default locale from a prefixed page", async () => {
    const nav = await switcherHtml("/ar");
    expect(nav).toContain('href="/"');
    expect(nav).toContain('href="/ar"');
  });

  it("keeps the path on the prefixed locale's nested route", async () => {
    const nav = await switcherHtml("/ar/services");
    expect(nav).toContain('href="/services"');
    expect(nav).toContain('href="/ar/services"');
  });

  it("names each target's language for a reader and a crawler", async () => {
    const nav = await switcherHtml("/");
    expect(nav).toContain('hreflang="en"');
    expect(nav).toContain('hreflang="ar"');
    expect(nav).toContain('lang="ar"');
    expect(nav).toContain('dir="rtl"');
    expect(nav).toContain("العربية");
  });

  it("carries an accessible label, and takes the one a site passes", async () => {
    const byDefault = await switcherHtml("/");
    expect(byDefault).toContain('aria-label="Language"');
    const labelled = await switcherHtml("/labelled");
    expect(labelled).toContain('aria-label="Choose a language"');
  });

  it("is in the HTML the server sends, before any client JavaScript runs", async () => {
    // The fetch below never executes a script: whatever is in this HTML is what a reader with JavaScript disabled, and
    // a crawler, receives.
    const response = await fetch(`${origin}/services`);
    const html = await response.text();
    expect(html).toContain('href="/ar/services"');
  });
});
