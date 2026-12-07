import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRouteManifest, resetUnroutablePageWarnings } from "../src/compiler/index.js";

// A page file whose bracket segment the router cannot parse still becomes a route, but at a
// literal path with the brackets in it, so every request a person would make 404s and nothing
// says why. The warning has to name the file, the path it got, and what is supported.

const root = "/tmp/resux-routing-warning";
const page = (name: string) => `${root}/pages/${name}`;

beforeEach(() => {
  resetUnroutablePageWarnings();
});

describe("pages that can never be reached", () => {
  it("warns for an optional-param filename and keeps the route where it already was", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = createRouteManifest(root, [page("opt/[[id]].vue")]);
      // Behaviour is unchanged on purpose: the file still becomes this route.
      expect(routes.map((route) => route.path)).toEqual(["/opt/[[id]]"]);
      expect(warn).toHaveBeenCalledTimes(1);
      const text = String(warn.mock.calls[0][0]);
      expect(text).toContain("[[id]]");
      expect(text).toContain("/opt/[[id]]");
      expect(text).toContain("[...slug].vue");
      expect(text).toContain("opt/[[id]].vue");
    } finally {
      warn.mockRestore();
    }
  });

  it("warns for a doubled extension", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = createRouteManifest(root, [page("users/[id].vue.vue")]);
      expect(routes.map((route) => route.path)).toEqual(["/users/[id].vue"]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain("[id].vue");
    } finally {
      warn.mockRestore();
    }
  });

  it("warns once per file even when the manifest is built twice", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      createRouteManifest(root, [page("opt/[[id]].vue")]);
      createRouteManifest(root, [page("opt/[[id]].vue")]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("stays quiet for index, static, dynamic and catch-all pages", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const routes = createRouteManifest(root, [
        page("index.vue"),
        page("about.vue"),
        page("users/[id].vue"),
        page("docs/[...slug].vue"),
      ]);
      expect(warn).not.toHaveBeenCalled();
      expect(routes.map((route) => route.path).sort()).toEqual(["/", "/about", "/docs/:slug*", "/users/:id"]);
    } finally {
      warn.mockRestore();
    }
  });
});
