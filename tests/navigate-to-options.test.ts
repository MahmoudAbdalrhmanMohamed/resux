import { describe, expect, it } from "vitest";
import { getClientRuntimeSource, navigateTo } from "resuxjs/runtime";

describe("navigateTo options", () => {
  it("returns only type, to and statusCode by default", () => {
    expect(navigateTo("/login")).toEqual({ type: "redirect", to: "/login", statusCode: undefined });
    expect(navigateTo("/login", { statusCode: 301 })).toEqual({ type: "redirect", to: "/login", statusCode: 301 });
  });

  it("threads replace and viewTransition into the redirect result", () => {
    expect(navigateTo("/login", { replace: false })).toEqual({
      type: "redirect",
      to: "/login",
      statusCode: undefined,
      replace: false
    });
    expect(navigateTo("/login", { viewTransition: true, statusCode: 302 })).toEqual({
      type: "redirect",
      to: "/login",
      statusCode: 302,
      viewTransition: true
    });
    expect(navigateTo("/login", { replace: true, viewTransition: false })).toEqual({
      type: "redirect",
      to: "/login",
      statusCode: undefined,
      replace: true,
      viewTransition: false
    });
  });

  it("types the documented calls", () => {
    type Options = NonNullable<Parameters<typeof navigateTo>[1]>;
    const withViewTransition: Options = { viewTransition: true };
    const withReplace: Options = { replace: false };
    const withAll: Options = { statusCode: 302, replace: true, viewTransition: false };
    expect(withViewTransition.viewTransition).toBe(true);
    expect(withReplace.replace).toBe(false);
    expect(withAll.statusCode).toBe(302);
  });

  it("threads the options through the client runtime redirect helpers", () => {
    const source = getClientRuntimeSource();
    // defineClientRouteRedirect keeps the caller's options on the result.
    expect(source).toContain('{ replace: options.replace }');
    expect(source).toContain('{ viewTransition: options.viewTransition }');
    // The normalized middleware result keeps them for the navigation that follows.
    expect(source).toContain('{ replace: result.replace }');
    expect(source).toContain('{ viewTransition: result.viewTransition }');
    // The navigation itself honors an explicit replace instead of forcing one.
    expect(source).toContain("replace:middlewareResult.replace??true");
  });
});
