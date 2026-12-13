import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";
import { formatHalalRefusal } from "../src/halal-core/runtime/refusal.js";

// The verdict cache was keyed on the response body alone. The decision also reads the route - a route whose path is what
// the rules match is refused because of the route - so a body judged clean on /clean was served as allowed on
// /casino-deals, from the cache, without the route being read again. That is a fail-open in a scanner whose promise is
// that it cannot be got past. The key is now the canonical serialization of the content the scan reads, plus the policy
// and the ceiling, so two routes can never share a verdict and the same request to the same route still hits.
function scanner(limit?: number) {
  return createHalalResponseScanner({
    appRoot: os.tmpdir(),
    policy: limit ? { halalAI: { runtimeScanMaxCharacters: limit } } : {},
  });
}

describe("the runtime verdict cache is keyed on what the decision reads", () => {
  it("does not serve one route's allowed verdict to another route", async () => {
    const shared = scanner();
    const body = '{"a":1}';

    const clean = await shared.scanResponse({ kind: "json", route: "/clean", body });
    const haramRoute = await shared.scanResponse({ kind: "json", route: "/casino-deals", body });

    expect(clean.outcome).toBe("allow");
    // The route is what makes this one haram, and it has to be read even though the body was judged a moment ago.
    expect(haramRoute.outcome).toBe("refuse");
    expect(haramRoute.cached).toBe(false);
    expect(haramRoute.decision?.categories).toContain("haram_business");
  });

  it("still hits for the same request to the same route, with the same reason", async () => {
    const shared = scanner(200);
    const body = "y".repeat(201);

    const first = await shared.scanResponse({ kind: "text", route: "/api/over", body });
    const second = await shared.scanResponse({ kind: "text", route: "/api/over", body });

    expect(first.outcome).toBe("refuse");
    expect(second.cached).toBe(true);
    expect(second.refusal).toEqual(first.refusal);
    expect(formatHalalRefusal("json", second.refusal).body).toBe(formatHalalRefusal("json", first.refusal).body);
  });

  it("keeps hitting after another route has been scanned in between", async () => {
    const shared = scanner();
    const body = '{"offer":"fresh bread"}';

    const first = await shared.scanResponse({ kind: "json", route: "/api/bread", body });
    await shared.scanResponse({ kind: "json", route: "/casino-deals", body: '{"a":1}' });
    const again = await shared.scanResponse({ kind: "json", route: "/api/bread", body });

    expect(first.outcome).toBe("allow");
    expect(again.outcome).toBe("allow");
    expect(again.cached).toBe(true);
  });
});
