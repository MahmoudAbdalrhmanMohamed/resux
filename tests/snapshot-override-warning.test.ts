import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildProject } from "resuxjs/compiler";
import { warnAboutSnapshotOverrides } from "../src/compiler/index.js";

type WarnSpy = ReturnType<typeof vi.spyOn>;

function warnings(spy: WarnSpy): string[] {
  return spy.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.includes("snapshot target"));
}

describe("snapshot override warning", () => {
  let warn: WarnSpy;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("names the app entry and the page file when a page wins the same target", () => {
    warnAboutSnapshotOverrides(
      [{ key: "nun-cart-count-v1", path: "count", target: "#nun-cart-count" }],
      [{
        id: "cart",
        path: "/cart-override-warning",
        file: "pages/cart-override-warning.vue",
        params: [],
        componentId: "c1",
        meta: { snapshot: [{ key: "page-cart-count", path: "count", target: "#nun-cart-count" }] },
      }],
    );

    const lines = warnings(warn);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('snapshot target "#nun-cart-count"');
    expect(lines[0]).toContain('key "nun-cart-count-v1", path "count"');
    expect(lines[0]).toContain("pages/cart-override-warning.vue");
    expect(lines[0]).toContain('key "page-cart-count"');
    expect(lines[0]).toContain("The page entry wins");
  });

  it("stays silent for a page target the app does not declare", () => {
    warnAboutSnapshotOverrides(
      [{ key: "app-only", path: "count", target: "#nun-cart-count" }],
      [{
        id: "other",
        path: "/other",
        file: "pages/other.vue",
        params: [],
        componentId: "c2",
        meta: { snapshot: [{ key: "page-only", path: "count", target: "#other-badge" }] },
      }],
    );

    expect(warnings(warn)).toHaveLength(0);
  });

  it("stays silent when there are no app entries at all", () => {
    warnAboutSnapshotOverrides(
      [],
      [{
        id: "solo",
        path: "/solo",
        file: "pages/solo.vue",
        params: [],
        componentId: "c3",
        meta: { snapshot: [{ key: "page-only", path: "count", target: "#solo" }] },
      }],
    );

    expect(warnings(warn)).toHaveLength(0);
  });

  it("warns once per route and target across repeated manifest builds", () => {
    const app = [{ key: "nun-cart-count-v1", path: "count", target: "#nun-cart-count" }];
    const routes = [{
      id: "repeat",
      path: "/repeat-warning",
      file: "pages/repeat-warning.vue",
      params: [],
      componentId: "c4",
      meta: { snapshot: [{ key: "page-cart-count", path: "count", target: "#nun-cart-count" }] },
    }];
    warnAboutSnapshotOverrides(app, routes);
    warnAboutSnapshotOverrides(app, routes);

    expect(warnings(warn)).toHaveLength(1);
  });

  it("reaches the build through the manifest, not only when called directly", async () => {
    const root = path.join(os.tmpdir(), `resux-snapshot-override-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(
      path.join(root, "pages", "index.vue"),
      `<script setup>definePageMeta({ snapshot: [{ key: "page-cart", path: "count", target: "#cart-count" }] })</script><template><span id="cart-count">0</span></template>`,
    );
    await writeFile(
      path.join(root, "resux.config.ts"),
      `export default defineResuxConfig({ snapshot: [{ key: "app-cart", path: "count", target: "#cart-count" }] })`,
    );

    await buildProject(root);

    const lines = warnings(warn);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("\n")).toContain('snapshot target "#cart-count"');
    expect(lines.join("\n")).toContain('key "app-cart"');
    expect(lines.join("\n")).toContain("pages/index.vue");
    expect(lines.join("\n")).toContain('key "page-cart"');
  }, 60000);
});
