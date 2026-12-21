import { afterEach, describe, expect, it, vi } from "vitest";
import { warnOnMiddlewareRedirectLoop } from "../src/server/runtime.js";

// Two page middlewares that redirect to each other leave the browser on its own "too many redirects" page, and nothing
// on the server said so. Following the chain means running the middleware again for each page it points at, so the
// check is development only: a page can rely on its middleware running exactly once per navigation, and a production
// server answers the plain redirect with nothing in the log. These tests hold both halves, at the seam the redirect
// reaches, because the production node handler cannot run in development mode.

interface MiddlewareRecord {
  id: string;
  name: string;
  mode: string;
  global: boolean;
  handler: (to: { path: string }) => unknown;
}

function manifestWith(middleware: MiddlewareRecord[], pages: string[]) {
  return {
    middleware,
    matchRoute: (pathname: string) => (pages.includes(pathname) ? { params: {}, route: { meta: {} } } : null),
  } as never;
}

function redirecting(paths: Record<string, string>, calls: string[]): MiddlewareRecord[] {
  return Object.keys(paths).map((path) => ({
    id: path,
    name: path,
    mode: "server",
    global: true,
    handler: (to: { path: string }) => {
      calls.push(to.path);
      return paths[to.path] ? { redirect: paths[to.path] } : undefined;
    },
  }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("route middleware redirect loop", () => {
  it("names the loop in development, following the chain once", async () => {
    const calls: string[] = [];
    const manifest = manifestWith(redirecting({ "/a": "/b", "/b": "/a" }, calls), ["/a", "/b"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await warnOnMiddlewareRedirectLoop(manifest, new URL("http://app.test/a"), "/b", true);

    const loops = warn.mock.calls.map((call) => call.map(String).join(" ")).filter((line) => line.includes("redirects in a loop"));
    expect(loops).toHaveLength(1);
    expect(loops[0]).toContain("/a -> /b -> /a");
    // The chain is what costs the extra run, so it is asserted rather than assumed: one consultation of the target.
    expect(loops[0]).toContain("development check");
    expect(calls).toEqual(["/b"]);
  });

  it("says nothing and runs no middleware in production", async () => {
    const calls: string[] = [];
    const manifest = manifestWith(redirecting({ "/c": "/d", "/d": "/c" }, calls), ["/c", "/d"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await warnOnMiddlewareRedirectLoop(manifest, new URL("http://app.test/c"), "/d", false);

    expect(warn).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("says nothing when the redirect ends on a page", async () => {
    const calls: string[] = [];
    const manifest = manifestWith(redirecting({ "/old": "/home" }, calls), ["/old", "/home"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await warnOnMiddlewareRedirectLoop(manifest, new URL("http://app.test/old"), "/home", true);

    expect(warn).not.toHaveBeenCalled();
    expect(calls).toEqual(["/home"]);
  });

  it("checks a starting path once, however many times it redirects", async () => {
    const calls: string[] = [];
    const manifest = manifestWith(redirecting({ "/e": "/f", "/f": "/e" }, calls), ["/e", "/f"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await warnOnMiddlewareRedirectLoop(manifest, new URL("http://app.test/e"), "/f", true);
    await warnOnMiddlewareRedirectLoop(manifest, new URL("http://app.test/e"), "/f", true);

    expect(warn.mock.calls.filter((call) => call.map(String).join(" ").includes("redirects in a loop"))).toHaveLength(1);
  });
});
