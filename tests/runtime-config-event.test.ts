import { describe, expect, it } from "vitest";
import { useRuntimeConfig } from "resuxjs/runtime";

const config = { public: { apiBase: "/api-base" }, apiSecret: "secret-value" };

function handlerEvent() {
  return {
    path: "/api/config",
    method: "GET",
    query: {},
    params: {},
    node: { req: {}, res: {} },
    context: { resuxRuntimeConfig: config },
  };
}

describe("useRuntimeConfig(event)", () => {
  it("reads the runtime config the server carries on the event", () => {
    const event = handlerEvent();
    expect(useRuntimeConfig(event)).toBe(config);
    expect(useRuntimeConfig(event).public.apiBase).toBe("/api-base");
  });

  it("keeps the setup-only error when called with no event", () => {
    expect(() => useRuntimeConfig()).toThrow(/useResuxApp\(\) is only available/);
  });
});
