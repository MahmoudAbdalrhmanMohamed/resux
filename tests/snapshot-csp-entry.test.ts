import { describe, expect, it } from "vitest";
import { getSnapshotCspHash } from "../src/runtime/snapshot.js";
import { getSnapshotCspHash as fromEntry } from "../src/runtime/snapshot-csp.js";

// The docs tell an app to import the hash from its own entry, the way the resume bootstrap has one. This pins the
// entry to the program's hash, so the documented import cannot drift from what the page actually emits.
describe("the snapshot CSP entry", () => {
  it("exports the same hash the emitted program hashes to", () => {
    expect(fromEntry()).toBe(getSnapshotCspHash());
    expect(fromEntry()).toMatch(/^'sha256-[A-Za-z0-9+/=]+'$/);
  });
});
