import { describe, expect, it } from "vitest";
import { announcedDevServerUrl, waitForAnnouncedDevServerUrl } from "./helpers/dev-server-url.ts";

// The dev server walks forward from the port it was given when that port is taken, so the tests that start it have to
// read the port it actually bound. This file pins that reading and the two ways it can go wrong: a banner that never
// arrives, and a server that dies before it says anything.

describe("reading the dev server's announcement", () => {
  it("reads the port the server bound, not the one it was given", () => {
    expect(
      announcedDevServerUrl("Port 40501 is busy, using 40502 instead.\nResux dev server running at http://[::]:40502\n"),
    ).toBe("http://127.0.0.1:40502");
  });

  it("reads a banner that names a reachable host", () => {
    expect(announcedDevServerUrl("Resux dev server running at http://127.0.0.1:3000\n")).toBe(
      "http://127.0.0.1:3000",
    );
  });

  it("says nothing while the server has only complained about the port", () => {
    expect(announcedDevServerUrl("Port 40501 is busy, using 40502 instead.\n")).toBeNull();
  });
});

describe("waiting for the announcement", () => {
  it("fails with the child's own output when the server dies first", async () => {
    await expect(
      waitForAnnouncedDevServerUrl({
        readOutput: () => "ResuxCompileError: Expression expected.\n",
        child: { exitCode: 1, signalCode: null },
        deadlineMs: 5_000,
      }),
    ).rejects.toThrow(/exited before it announced a port[\s\S]*ResuxCompileError/);
  });

  it("returns the announced URL once the server gets there", async () => {
    let output = "Port 40501 is busy, using 40502 instead.\n";
    const announced = waitForAnnouncedDevServerUrl({
      readOutput: () => output,
      child: { exitCode: null, signalCode: null },
      deadlineMs: 5_000,
    });
    setTimeout(() => {
      output += "Resux dev server running at http://[::]:41234\n";
    }, 50);
    await expect(announced).resolves.toBe("http://127.0.0.1:41234");
  });

  it("fails with the output when the deadline passes with no announcement", async () => {
    await expect(
      waitForAnnouncedDevServerUrl({
        readOutput: () => "still building\n",
        child: { exitCode: null, signalCode: null },
        deadlineMs: 200,
      }),
    ).rejects.toThrow(/did not announce a port within 200ms[\s\S]*still building/);
  });
});
