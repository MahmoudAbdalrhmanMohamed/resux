import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, renderDocument } from "resuxjs/runtime";

// A priority image preload is the one head entry whose position changes what the browser starts fetching first, so it
// is inserted ahead of entries that were added before it. Nothing pinned that: removing the ordering passed the whole
// head and media set, and a regression there would only show up as a slower first paint in production.
const page = defineComponent({
  id: "m-priority-head",
  name: "PriorityHead",
  file: "PriorityHead.vue",
  handlers: [],
  script: (ctx) => {
    ctx.useHead({ link: [{ rel: "stylesheet", href: "/theme.css" }] } as never);
    ctx.useHead({ link: [{ rel: "preload", href: "/hero.webp", as: "image", fetchpriority: "high" }] } as never);
    return {};
  },
  template: [{ type: "element", tag: "main", attrs: [], events: [], children: [{ type: "text", value: "home" }] }],
});

describe("a priority image preload in the head", () => {
  it("is emitted ahead of the entries added before it", async () => {
    const result = await renderApp({ page, route: { path: "/", params: {}, query: {} }, components: {} });
    const document = renderDocument(result as never, "Priority preload");

    const hero = document.indexOf("hero.webp");
    const theme = document.indexOf("theme.css");
    expect(hero, "the priority preload is in the document").toBeGreaterThan(-1);
    expect(theme, "the earlier stylesheet is in the document").toBeGreaterThan(-1);
    expect(hero).toBeLessThan(theme);
  });
});
