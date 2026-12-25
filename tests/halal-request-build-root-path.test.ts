import { describe, expect, it } from "vitest";
import { readHalalBody } from "../src/halal-core/runtime/requestScan.js";

// A rule applied to some bodies and not others is the shape this guard exists to remove, so the request-body scan reads
// a body without the build's own paths exactly as the response scan does: a project root named at random is a machine
// value, and a request body that echoes one is not content.

function eventWithBody(body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  const req = {
    async *[Symbol.asyncIterator]() {
      yield payload;
    },
  };
  return { path: "/api/echo", node: { req } } as never;
}

const ROOT = "/tmp/resux-browser-CsAmUf";

describe("the request-body scan reads a body without the build's own paths", () => {
  it("accepts a body whose only match is inside the app root's path", async () => {
    const body = await readHalalBody(eventWithBody({ note: `built at ${ROOT}/browser-app` }), { policy: {}, appRoot: ROOT });
    expect(JSON.stringify(body)).toContain(`${ROOT}/browser-app`);
  });

  it("refuses to scan at all without the app root, rather than scanning against the wrong one", async () => {
    // The option is required in the type; this is the runtime half, for a caller the type cannot reach. A body scanned
    // without the server's own root is a body the rules read with the wrong paths blanked.
    await expect(readHalalBody(eventWithBody({ note: "fresh bread" }), {} as never))
      .rejects.toThrow(/readHalalBody needs the app root/);
  });

  it("gives the old one-argument call the refusal, not a TypeError", async () => {
    // `readHalalBody(event)` is what every caller written before this change does, and it must hear the sentence that
    // names the option rather than a crash inside the check.
    await expect((readHalalBody as unknown as (event: unknown) => Promise<unknown>)(eventWithBody({ note: "fresh bread" })))
      .rejects.toThrow(/readHalalBody needs the app root/);
  });

  it("still withholds the term written as a word", async () => {
    await expect(readHalalBody(eventWithBody({ note: "csamporn" }), { policy: {}, appRoot: ROOT }))
      .rejects.toThrow(/withheld/);
  });
});
