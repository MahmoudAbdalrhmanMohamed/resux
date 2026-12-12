import os from "node:os";
import { describe, expect, it } from "vitest";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";

// Two things a refused response needs to be answerable and correct.
//
// The log line carried status and categories only, and the 451 body never echoes the content, so a refused page left
// no record of what matched and nobody could answer the question afterwards. The line now names the matched snippets.
//
// And a response carries the hashes the build gave its assets. Their letters are not words anyone wrote: the chunk
// hash `CSAMKMr1` matched the child-safety rule and refused a clean page with category illegal_criminal. The
// built-output pass already blanks exactly these generated shapes for the same reason; the runtime scan now does too.
function scanner() {
  const lines: string[] = [];
  const instance = createHalalResponseScanner({
    appRoot: os.tmpdir(),
    policy: {},
    logger: (line) => lines.push(line),
  });
  return { instance, lines };
}

describe("a runtime refusal says what matched", () => {
  it("puts the matched snippets on the log line", async () => {
    const { instance, lines } = scanner();
    const verdict = await instance.scanResponse({
      kind: "json",
      route: "/api/deals",
      body: '{"offer":"online casino jackpot"}',
    });

    expect(verdict.outcome).toBe("refuse");
    const line = lines.join("\n");
    expect(line).toContain("withheld json response for /api/deals");
    expect(line).toContain("categories: haram_business");
    expect(line).toContain('matched: "casino", "jackpot"');
  });
});

describe("generated tokens are not matched as text", () => {
  it("allows a chunk name whose hash letters spell a rule term", async () => {
    const { instance } = scanner();
    const verdict = await instance.scanResponse({
      kind: "html",
      route: "/",
      body: '<script src="/__resux/m68.CSAMKMr1.js"></script>',
    });

    // This exact body was refused as illegal_criminal before the hashes were blanked.
    expect(verdict.outcome).toBe("allow");
  });

  it("still refuses the same letters written as text", async () => {
    const { instance } = scanner();
    const verdict = await instance.scanResponse({ kind: "html", route: "/", body: "<p>csam</p>" });
    expect(verdict.outcome).toBe("refuse");
    expect(verdict.decision?.categories).toContain("illegal_criminal");
  });
});
