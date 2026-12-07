import path from "node:path";
import { describe, expect, it } from "vitest";
import { getQuery, getRouterParam, readBody, setHeader, setResponseStatus } from "resuxjs/runtime";

describe("server event helpers", () => {
  it("sets response headers through the h3-style helper", () => {
    const headers = new Map<string, number | string | string[]>();
    const event = {
      path: "/api/message",
      method: "GET",
      query: {},
      params: {},
      node: {
        req: {},
        res: {
          setHeader(name: string, value: number | string | string[]) {
            headers.set(name, value);
          }
        }
      }
    };

    setHeader(event, "x-app", "resux");

    expect(headers.get("x-app")).toBe("resux");
  });

  it("returns the query the server parsed onto the event", () => {
    const event = {
      path: "/api/search",
      method: "GET",
      query: { q: "resux", page: "2" },
      params: {},
      node: { req: { url: "/api/search?q=resux&page=2" }, res: {} }
    };

    expect(getQuery(event)).toEqual({ q: "resux", page: "2" });
  });

  it("reads a route param from the event", () => {
    const event = {
      path: "/api/users/42",
      method: "GET",
      query: {},
      params: { id: "42" },
      node: { req: {}, res: {} }
    };

    expect(getRouterParam(event, "id")).toBe("42");
    expect(getRouterParam(event, "missing")).toBeUndefined();
  });

  it("sets the response status the client receives", () => {
    const res: { statusCode?: number; statusMessage?: string } = { statusCode: 200 };
    const event = {
      path: "/api/tea",
      method: "GET",
      query: {},
      params: {},
      node: { req: {}, res }
    };

    setResponseStatus(event, 418, "teapot");

    expect(res.statusCode).toBe(418);
    expect(res.statusMessage).toBe("teapot");
  });

  it("reads JSON request bodies", async () => {
    const event = {
      path: "/api/message",
      method: "POST",
      query: {},
      params: {},
      node: {
        req: {
          async *[Symbol.asyncIterator]() {
            yield Buffer.from('{"message":"hello"}');
          }
        },
        res: {}
      }
    };

    await expect(readBody<{ message: string }>(event)).resolves.toEqual({ message: "hello" });
  });
});
