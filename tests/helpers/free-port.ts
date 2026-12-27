import { createServer } from "node:net";

/**
 * A port nothing is listening on right now.
 *
 * The port is not reserved: the probe binds port 0, reads the number the kernel handed out, and closes, so anything on
 * the machine can take it in the moment between this returning and the caller binding it. Every test that used to keep
 * its own copy of this function had that same window, and `resux dev` refuses an explicit `--port` that is taken rather
 * than walking forward, so losing the race exits the child before it listens and fails the whole file. A test that
 * hands this port to a spawned server should start it through
 * `waitForAnnouncedDevServerUrlWithPortRetry` (tests/helpers/dev-server-url.ts), which starts again on a fresh port.
 */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
