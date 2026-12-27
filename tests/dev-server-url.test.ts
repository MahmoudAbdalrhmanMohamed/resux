import { describe, expect, it } from "vitest";
import {
  announcedDevServerUrl,
  waitForAnnouncedDevServerUrl,
  waitForAnnouncedDevServerUrlWithPortRetry,
} from "./helpers/dev-server-url.ts";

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

// A test that probes for a free port and passes it as `--port` has a window between the probe and the bind. `resux dev`
// refuses an explicit port that is taken rather than walking forward, so losing that race used to fail the whole file
// with "The dev server exited before it announced a port". These cases pin the retry that closes it, in both
// directions: a port race is retried on a fresh port and passes, and a run where every attempt loses still fails,
// naming the ports, the count and the last error. The third case is the control that keeps this from becoming a
// swallow-everything wrapper: a failure that is not a port race is thrown as it was, on the first attempt.
describe("retrying a dev server that lost the port race", () => {
  const portTaken = (port: number) => `Port ${port} is already in use. Stop what is listening there, or pass a different --port.\n`;

  it("starts again on a fresh port when the first one was taken, and returns the port that answered", async () => {
    const stopped: number[] = [];
    const ports = [40501, 40502];
    const result = await waitForAnnouncedDevServerUrlWithPortRetry({
      attempts: 3,
      deadlineMs: 5_000,
      start: () => {
        const port = ports.shift() as number;
        const taken = port === 40501;
        return {
          port,
          child: taken ? { exitCode: 1, signalCode: null } : { exitCode: null, signalCode: null },
          readOutput: () =>
            taken ? portTaken(port) : `Resux dev server running at http://[::]:${port}\n`,
          stop: () => {
            stopped.push(port);
          },
        };
      },
    });

    expect(result).toEqual({ url: "http://127.0.0.1:40502", port: 40502, attempts: 2 });
    // The attempt that lost is ended before the next one starts, or the second server would fight the first for the app.
    expect(stopped).toEqual([40501]);
  });

  it("fails when every attempt loses, naming the ports, the count and the last error", async () => {
    const stopped: number[] = [];
    const ports = [40501, 40502, 40503];
    await expect(
      waitForAnnouncedDevServerUrlWithPortRetry({
        attempts: 3,
        deadlineMs: 5_000,
        start: () => {
          const port = ports.shift() as number;
          return {
            port,
            child: { exitCode: 1, signalCode: null },
            readOutput: () => portTaken(port),
            stop: () => {
              stopped.push(port);
            },
          };
        },
      }),
    ).rejects.toThrow(/after 3 attempts[\s\S]*Ports tried: 40501, 40502, 40503[\s\S]*Last error: Port 40503 is already in use/);
    expect(stopped).toEqual([40501, 40502, 40503]);
  });

  it("does not retry a failure that is not the port race", async () => {
    let started = 0;
    await expect(
      waitForAnnouncedDevServerUrlWithPortRetry({
        attempts: 3,
        deadlineMs: 5_000,
        start: () => {
          started += 1;
          return {
            port: 40501,
            child: { exitCode: 1, signalCode: null },
            readOutput: () => "ResuxCompileError: Expression expected.\n",
            stop: () => {},
          };
        },
      }),
    ).rejects.toThrow(/exited before it announced a port[\s\S]*ResuxCompileError/);
    // One attempt: a compile error is the test's answer, not something to try again on another port.
    expect(started).toBe(1);
  });
});
