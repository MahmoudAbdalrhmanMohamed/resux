import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { mediaLoopbackPort } from "../src/server/runtime.ts";

// The decision this pins is the one the SSRF fix turns on: which port the media endpoints may treat as this server's
// own loopback origin. It used to be `socket.localPort` alone, which is set in every process, so any request naming
// 127.0.0.1:<the server's port> made the server fetch itself. The socket is not the answer either: behind a reverse proxy
// on the same host every production request arrives on loopback. What decides is the origin the app states about
// itself; the socket and the dev flag are only the fallback for an app that states nothing.

function fakeRequest(localAddress: string, localPort: number): IncomingMessage {
  return { socket: { localAddress, localPort } } as unknown as IncomingMessage;
}

describe("mediaLoopbackPort", () => {
  it("grants the carve-out for an app that says it is served from loopback", () => {
    // Configuration, so nothing a request carries can widen it and a proxy in front changes nothing.
    expect(mediaLoopbackPort("http://127.0.0.1:4321", fakeRequest("10.0.0.5", 9000), false)).toBe(4321);
    expect(mediaLoopbackPort("http://localhost:4321", fakeRequest("10.0.0.5", 9000), undefined)).toBe(4321);
    expect(mediaLoopbackPort("https://[::1]:8443", fakeRequest("10.0.0.5", 9000), false)).toBe(8443);
  });

  it("grants nothing for an app that says it is public, whatever the socket or the mode", () => {
    expect(mediaLoopbackPort("https://example.com", fakeRequest("127.0.0.1", 4321), true)).toBeUndefined();
    expect(mediaLoopbackPort("https://example.com", fakeRequest("127.0.0.1", 4321), false)).toBeUndefined();
  });

  it("grants nothing in production for an app that states no origin, even over loopback", () => {
    // The reverse-proxy case: nginx on the same host forwards every request from 127.0.0.1.
    expect(mediaLoopbackPort(undefined, fakeRequest("127.0.0.1", 4321), false)).toBeUndefined();
    expect(mediaLoopbackPort(undefined, fakeRequest("127.0.0.1", 4321), undefined)).toBeUndefined();
  });

  it("keeps the dev server's own carve-out when the app states no origin", () => {
    expect(mediaLoopbackPort(undefined, fakeRequest("127.0.0.1", 4321), true)).toBe(4321);
    expect(mediaLoopbackPort(undefined, fakeRequest("::1", 4321), true)).toBe(4321);
    expect(mediaLoopbackPort(undefined, fakeRequest("10.0.0.5", 4321), true)).toBeUndefined();
  });
});
