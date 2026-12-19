import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";
import { Icon } from "../src/icons/index.js";

// A dynamically named icon is rendered by the template renderer on the server and by the Vue component once the
// component takes over. If the two disagree on the size an icon renders at when nothing sets one, the icon changes size
// on the page: a layout shift, not a preference. Both paths answer with one number, the component's own size default.

const componentDefault = (Icon as unknown as { props?: { size?: { default?: unknown } } }).props?.size?.default;

async function renderDynamicIcon(iconsConfig: Record<string, unknown>): Promise<string> {
  const page = defineComponent({
    id: "icons-parity-page",
    name: "IconsParityPage",
    file: "IconsParityPage.vue",
    handlers: [],
    async script() {
      return { iconName: "lucide:check" };
    },
    // A dynamic name is the case the build-time transform cannot inline, so the template renderer owns it.
    template: [
      {
        type: "element",
        tag: "Icon",
        attrs: [{ kind: "dynamic", name: "name", value: "iconName" }],
        children: []
      }
    ]
  });

  const result = await renderApp({
    page,
    route: { path: "/", params: {}, query: {} },
    runtimeConfig: {
      public: {
        icons: { component: "Icon", mode: "svg", ssr: true, lazy: false, ...iconsConfig }
      }
    }
  });
  return result.html;
}

function renderedIconSize(html: string): string {
  const span = html.match(/<span[^>]*data-icon-name[^>]*>/)?.[0] ?? "";
  return /font-size:\s*([^;"]+)/.exec(span)?.[1].trim() ?? "";
}

describe("an icon renders at the same size before and after the component takes over", () => {
  it("gives a dynamically named icon the Vue component's own default size", async () => {
    expect(componentDefault, "the component declares a size default").toBeTruthy();
    expect(renderedIconSize(await renderDynamicIcon({}))).toBe(String(componentDefault));
  });

  it("still lets the project's defaultSize override that number on both paths", async () => {
    expect(renderedIconSize(await renderDynamicIcon({ defaultSize: "3em" }))).toBe("3em");
  });

  it("sizes the CSS-mode span the same way", async () => {
    const html = await renderDynamicIcon({ mode: "css" });
    const span = html.match(/<span[^>]*data-icon-name[^>]*>/)?.[0] ?? "";
    expect(/width:\s*([^;"]+)/.exec(span)?.[1].trim()).toBe(String(componentDefault));
  });
});
