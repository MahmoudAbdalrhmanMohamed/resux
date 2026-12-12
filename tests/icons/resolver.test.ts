import { describe, it, expect, vi } from "vitest";
import { resolveIconSync, resolveIconAsync } from "../../src/icons/resolver.js";
import { registerStaticIcon } from "../../src/icons/registry.js";
import { registerOfflineCollection } from "../../src/icons/offline-loader.js";
// The resolver asks the Node sources registry for the disk and offline loaders instead of importing them, so that a
// client build never reaches node:fs. The package's Node entry registers them by calling the function, which a bundler
// cannot drop; this test imports the resolver directly, so it registers them the same way the entry does.
import { registerNodeIconSources } from "../../src/icons/node-sources.js";

registerNodeIconSources();

describe("unified icon resolver", () => {
  it("resolves static icons synchronously", () => {
    registerStaticIcon("test-prefix:icon-a", { path: "M0 0" });
    const resolved = resolveIconSync("test-prefix:icon-a");
    expect(resolved).not.toBeNull();
    expect(resolved?.path).toBe("M0 0");
  });

  it("resolves offline collections synchronously", () => {
    registerOfflineCollection("test-bundle", {
      prefix: "test-bundle",
      icons: {
        check: { body: '<path d="M5 5l5 5"/>' },
      },
    });

    const resolved = resolveIconSync("test-bundle:check");
    expect(resolved).not.toBeNull();
    expect(resolved?.body).toContain("M5 5l5 5");
  });

  it("resolves built-in bare aliases and raw registry keys like hamburger", () => {
    registerStaticIcon("hamburger", { path: "M0 0h24v2H0z" });
    const direct = resolveIconSync("hamburger");
    expect(direct).not.toBeNull();
    expect(direct?.path).toBe("M0 0h24v2H0z");

    const bareMail = resolveIconSync("mail");
    expect(bareMail).not.toBeNull();
  });

  it("resolves via API asynchronously when not available offline", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(`<svg viewBox="0 0 24 24"><path d="M12 12"/></svg>`, { status: 200 })
    ) as unknown as typeof fetch;

    const resolved = await resolveIconAsync("remote-set:sparkle");
    expect(resolved).not.toBeNull();
    expect(resolved?.viewBox).toBe("0 0 24 24");
  });

  it("resolves offline collections before static fallbacks", () => {
    registerOfflineCollection("material-symbols", {
      prefix: "material-symbols",
      icons: {
        mail: {
          body: '<path d="M99 99"/>',
          width: 24,
          height: 24,
        },
      },
    });

    const result = resolveIconSync("material-symbols:mail");
    expect(result).not.toBeNull();
    expect(result?.body).toBe('<path d="M99 99"/>');
  });
});
