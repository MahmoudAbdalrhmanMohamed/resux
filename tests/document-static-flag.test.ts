import { afterEach, describe, expect, it } from "vitest";
import { renderDocument } from "../src/runtime/index.js";
import { createRuntimeResult } from "./runtime-result-fixture.js";

// A static deployment has no /__resux/route endpoint, so the browser has to learn from the document
// that it should fetch /__resux/route/payloads/<route>.json instead. `resux build` marks the document
// with data-static on the payload block for that reason, and the client checks it at boot.
const page = () =>
  createRuntimeResult(`<button data-rx-on-click="s0:c0:go">Go</button>`, {
    scopes: { s0: { id: "s0", moduleId: "c0", state: { count: 0 }, asyncData: {} } },
    modules: { c0: "/__resux/handlers/c0.mjs" },
  });

const payloadTag = (html: string) => {
  const match = /<script type="application\/json" id="__rx_payload"([^>]*)>/.exec(html);
  expect(match).not.toBeNull();
  return match![1];
};

const originalStatic = process.env.RESUX_STATIC;

afterEach(() => {
  if (originalStatic === undefined) delete process.env.RESUX_STATIC;
  else process.env.RESUX_STATIC = originalStatic;
});

describe("data-static on the payload block", () => {
  it("stays off for a server-rendered page", () => {
    delete process.env.RESUX_STATIC;
    expect(payloadTag(renderDocument(page()))).not.toContain("data-static");
  });

  it("is written when the render is told the page is static", () => {
    delete process.env.RESUX_STATIC;
    expect(payloadTag(renderDocument(page(), "Home", { isStatic: true }))).toContain("data-static");
  });

  it("is written when the static build marks the process, which is what the prerenderer runs in", () => {
    process.env.RESUX_STATIC = "true";
    expect(payloadTag(renderDocument(page()))).toContain("data-static");
  });
});
