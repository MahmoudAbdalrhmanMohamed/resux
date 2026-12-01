import { afterEach, describe, expect, it, vi } from "vitest";
import { forceProductionForBuild } from "../src/cli.js";

describe("resux build forces production output", () => {
  afterEach(() => vi.restoreAllMocks());

  it("overrides development and prints one line", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env: NodeJS.ProcessEnv = { NODE_ENV: "development" };
    expect(forceProductionForBuild("build", env)).toBe(true);
    expect(env.NODE_ENV).toBe("production");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("NODE_ENV was development");
  });

  it("sets production silently when NODE_ENV is unset or another value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unset: NodeJS.ProcessEnv = {};
    expect(forceProductionForBuild("build", unset)).toBe(true);
    expect(unset.NODE_ENV).toBe("production");
    const test: NodeJS.ProcessEnv = { NODE_ENV: "test" };
    expect(forceProductionForBuild("build", test)).toBe(true);
    expect(test.NODE_ENV).toBe("production");
    expect(warn).not.toHaveBeenCalled();
  });

  it("does nothing when already production or for other commands", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const prod: NodeJS.ProcessEnv = { NODE_ENV: "production" };
    expect(forceProductionForBuild("build", prod)).toBe(false);
    const dev: NodeJS.ProcessEnv = { NODE_ENV: "development" };
    expect(forceProductionForBuild("dev", dev)).toBe(false);
    expect(dev.NODE_ENV).toBe("development");
    expect(forceProductionForBuild("start", dev)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });
});
