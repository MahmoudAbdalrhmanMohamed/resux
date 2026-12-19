import { describe, expect, it } from "vitest";
import { createDeploymentGuide, createDockerfile } from "../src/deploy/files";
import { formatServerUrl } from "../src/cli";

// The scaffold now has two start scripts, and the difference is which interface the server binds: `start` is the
// build run on the machine that made it, `start:public` is the artifact served to somebody else. The Dockerfile is
// the one place where the wrong choice is invisible in a test and fatal in production - a container that runs the
// loopback script starts, passes its health check from inside, and answers nobody from outside. These two files are
// generated rather than shipped, so the assertion belongs on what the generator writes.
describe("the generated deployment files pick the start script a container needs", () => {
  it("the generated Dockerfile runs start:public", () => {
    const dockerfile = createDockerfile();
    expect(dockerfile).toContain('CMD ["npm", "run", "start:public"]');
    expect(dockerfile).not.toContain('CMD ["npm", "run", "start"]');
  });

  it("the generated guide says which script binds where, and uses the public one for a host", () => {
    const guide = createDeploymentGuide();
    expect(guide).toContain("npm run start:public");
    expect(guide).toContain("`npm run start` binds `localhost`");
    expect(guide).toContain("PORT=3000 npm run start:public");
    // The guide and the Dockerfile have to agree about what a container runs, or one of them is lying to a reader.
    expect(guide).toContain("the Dockerfile below uses it");
  });
});

// The banner is the only thing a person reads after starting a server, and it is the address they then try to reach.
// A server bound to every interface that announces localhost sends them to an address that answers on one machine.
describe("the start banner names the address the server actually bound", () => {
  it("keeps localhost reading naturally", () => {
    expect(formatServerUrl({ host: "localhost", port: 3000 })).toBe("http://localhost:3000");
    expect(formatServerUrl({ host: "127.0.0.1", port: 3000 })).toBe("http://127.0.0.1:3000");
  });

  it("names the all-interfaces address rather than localhost", () => {
    expect(formatServerUrl({ host: "0.0.0.0", port: 3000 })).toBe("http://0.0.0.0:3000");
  });

  it("brackets an IPv6 literal so the URL parses", () => {
    expect(formatServerUrl({ host: "::", port: 3000 })).toBe("http://[::]:3000");
    expect(formatServerUrl({ host: "::1", port: 3000 })).toBe("http://[::1]:3000");
  });

  it("falls back to localhost only when there is no host at all", () => {
    expect(formatServerUrl({ port: 3000 })).toBe("http://localhost:3000");
  });
});
