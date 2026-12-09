// @vitest-environment happy-dom
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp, renderDocument, type ComponentDefinition } from "resuxjs/runtime";
// The published specifier, resolved the way a consumer resolves it: this is not aliased in vitest.config.ts, so it
// comes from the package exports map. That is the point: the documented import has to exist as published.
import { getSnapshotCspHash } from "resuxjs/runtime/snapshot-csp";

const page: ComponentDefinition = defineComponent({
  id: "snapshot-csp-page",
  handlers: [],
  async script() {
    return { count: 0 };
  },
  template: [{
    type: "element",
    tag: "main",
    attrs: [],
    events: [],
    children: [{
      type: "element",
      tag: "span",
      attrs: [{ kind: "static", name: "id", value: "cart-count" }],
      events: [],
      children: [{ type: "text", value: "0" }],
    }],
  }],
});

const pageMeta = { snapshot: [{ key: "nun-cart", path: "count", target: "#cart-count" }] };

async function render(nonce?: string): Promise<string> {
  const result = await renderApp({
    page,
    route: { path: "/cart", params: {}, query: {} },
    pageMeta,
  });
  return renderDocument(result, "Cart", nonce ? { nonce } : undefined);
}

/** The inline program a page ships, taken from the document the renderer assembled. */
function inlineSnapshotScript(html: string): string {
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  const program = scripts.find((match) => !match[1].includes("application/json") && match[2].includes("localStorage"));
  expect(program).toBeTruthy();
  return program![2];
}

const hashOf = (source: string) => `'sha256-${createHash("sha256").update(source, "utf8").digest("base64")}'`;

// The docs tell an app to put getSnapshotCspHash() in script-src. That only works if it is the hash of the script the
// page actually emits, so the assertion is made against a rendered document rather than against the program constant.
describe("the snapshot CSP entry matches what a page emits", () => {
  it("hashes the inline program out of a rendered document", async () => {
    const html = await render();
    expect(hashOf(inlineSnapshotScript(html))).toBe(getSnapshotCspHash());
  });

  it("does not change when the page renders under a nonce, which is an attribute", async () => {
    const plain = await render();
    const withNonce = await render("r4nd0m");
    expect(withNonce).toContain('nonce="r4nd0m"');
    expect(inlineSnapshotScript(withNonce)).toBe(inlineSnapshotScript(plain));
    expect(hashOf(inlineSnapshotScript(withNonce))).toBe(getSnapshotCspHash());
  });

  it("is the only script the page ships that a CSP hash is needed for", async () => {
    const html = await render();
    const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
      .filter((match) => !match[1].includes("application/json") && !match[1].includes("src="));
    expect(scripts).toHaveLength(1);
  });
});
