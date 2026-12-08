import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "resuxjs/runtime";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// A slow request is the other half of "something is happening": a useFetch that takes 800ms leaves the page looking
// exactly as frozen as a slow navigation does. Every client $fetch runs inside one counter, and the mark on the route
// container is derived from the navigation and the data counter together, so neither can clear it for the other.

const probe = `
  document.body.innerHTML = '<div id="__resux"><main>Home</main></div>';
  globalThis.__RESUX__ = {
    route: { path: "/" },
    scopes: {},
    modules: {},
    config: { public: { router: {} } }
  };
  const root = function () { return document.getElementById("__resux"); };
  const marked = function () { return root().getAttribute("data-route-transition") === "loading"; };

  const endFirst = beginDataLoading();
  t(
    "marks the route container while a data request is in flight",
    marked() && root().getAttribute("aria-busy") === "true",
    root().getAttribute("data-route-transition") + "/" + root().getAttribute("aria-busy")
  );

  const endSecond = beginDataLoading();
  endFirst();
  t("keeps the mark while a nested request is still running", marked(), String(root().getAttribute("data-route-transition")));

  endSecond();
  t(
    "clears the mark when the last request finishes",
    !root().hasAttribute("data-route-transition") && !root().hasAttribute("aria-busy"),
    root().outerHTML.slice(0, 120)
  );

  setRouteTransition("start");
  const endDuringNavigation = beginDataLoading();
  endDuringNavigation();
  t(
    "a data request finishing during a navigation keeps the navigation mark",
    marked(),
    String(root().getAttribute("data-route-transition"))
  );
  setRouteTransition("idle");
  t("the navigation finishing clears the mark once no request is running", !marked(), String(root().getAttribute("data-route-transition")));

  const endDuringData = beginDataLoading();
  setRouteTransition("start");
  setRouteTransition("idle");
  t(
    "a navigation finishing during a data request keeps the data mark",
    marked(),
    String(root().getAttribute("data-route-transition"))
  );
  endDuringData();
  t("the last request finishing clears the mark", !marked(), String(root().getAttribute("data-route-transition")));

  document.body.insertAdjacentHTML(
    "beforeend",
    '<div data-rx-loading-indicator="true" hidden data-state="idle" data-duration="2000" data-throttle="0"><div role="progressbar"></div></div>'
  );
  const endWithElement = beginDataLoading();
  const loader = document.querySelector("[data-rx-loading-indicator]");
  const progress = Number(loader.style.getPropertyValue("--resux-progress").replace("%", ""));
  t(
    "a data request on its own starts the determinate bar near the start, not at the cap",
    progress > 0 && progress <= 40,
    String(progress)
  );
  t("the adopted element is the only bar on screen", document.querySelectorAll("[data-rx-loading-indicator]").length === 1, String(document.querySelectorAll("[data-rx-loading-indicator]").length));
  endWithElement();

  globalThis.__RESUX__.config = { public: { router: { loadingIndicator: false } } };
  const endDisabled = beginDataLoading();
  t("marks nothing when the project turned the indicator off", !marked(), String(root().getAttribute("data-route-transition")));
  endDisabled();
`;

describe("data loading", () => {
  it("marks the page while a client request is in flight and shares one mark with the router", async () => {
    const results = await runClientEngineProbe(probe);
    expectAllPass(results);
    expect(results.length).toBe(10);
  });

  it("wraps every client $fetch, so a component that fetches is covered too", () => {
    const source = getClientRuntimeSource();
    expect(source).toContain("const endDataLoading = beginDataLoading();");
    expect(source).toContain("endDataLoading();");
  });
});
