import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A slow request is the other half of "something is happening": a useFetch that takes 800ms leaves the page looking
// exactly as frozen as a slow navigation does. Every client $fetch runs inside one counter, so nested requests share
// a single mark, and the last one to finish is what clears it.

const probe = `
  document.body.innerHTML = '<div id="__resux"><main>Home</main></div>';
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: {},
    modules: {},
    config: { public: { router: {} } }
  };
  const root = function () { return document.getElementById("__resux"); };

  const endFirst = beginDataLoading();
  t(
    "marks the route container while a data request is in flight",
    root().getAttribute("data-route-transition") === "loading" && root().getAttribute("aria-busy") === "true",
    root().getAttribute("data-route-transition") + "/" + root().getAttribute("aria-busy")
  );

  const endSecond = beginDataLoading();
  endFirst();
  t(
    "keeps the mark while a nested request is still running",
    root().getAttribute("data-route-transition") === "loading",
    String(root().getAttribute("data-route-transition"))
  );

  endSecond();
  t(
    "clears the mark when the last request finishes",
    !root().hasAttribute("data-route-transition") && !root().hasAttribute("aria-busy"),
    root().outerHTML.slice(0, 120)
  );

  globalThis.__RESUX__.config = { public: { router: { loadingIndicator: false } } };
  const endDisabled = beginDataLoading();
  t(
    "marks nothing when the project turned the indicator off",
    !root().hasAttribute("data-route-transition"),
    String(root().getAttribute("data-route-transition"))
  );
  endDisabled();
`;

describe("data loading", () => {
  it("marks the page while a client request is in flight", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(4);
  });

  it("wraps every client $fetch, so a component that fetches is covered too", () => {
    const source = getClientRuntimeSource();
    expect(source).toContain("const endDataLoading = beginDataLoading();");
    expect(source).toContain("endDataLoading();");
  });
});
