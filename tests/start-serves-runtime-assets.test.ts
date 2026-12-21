import { describe, expect, it } from "vitest";
import { resolveResuxAssetPath } from "../src/server/runtime.ts";

// The build writes hashed handler, plugin, middleware, island and chunk files under /__resux/runtime/<dir>/.
// `resux start` and `resux preview` must map every URL the page references to the client output folder.
describe("resux start asset paths", () => {
  it.each(["handlers", "plugins", "middleware", "vue-islands"])("maps /__resux/runtime/%s/ files", (dir) => {
    expect(resolveResuxAssetPath(`/__resux/runtime/${dir}/m0.Cp7F-Grv.mjs`)).toBe(`client/runtime/${dir}/m0.Cp7F-Grv.mjs`);
  });

  it("keeps the older /__resux/<dir>/ layout working", () => {
    expect(resolveResuxAssetPath("/__resux/chunks/a.mjs")).toBe("client/chunks/a.mjs");
    expect(resolveResuxAssetPath("/__resux/handlers/m0.mjs")).toBe("client/handlers/m0.mjs");
  });

  it("still serves the hashed runtime client and rejects unknown runtime paths", () => {
    expect(resolveResuxAssetPath("/__resux/runtime/runtime-client.2949c4e39a.mjs")).toBe("client/runtime/runtime-client.2949c4e39a.mjs");
    expect(resolveResuxAssetPath("/__resux/runtime/secret/x.mjs")).toBeNull();
  });
});
