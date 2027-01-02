import { describe, expect, it } from "vitest";
import {
  getResumeBootstrapSource,
  getStaticResumeBootstrapSource,
} from "../src/runtime/resume.js";

describe("resume at load is an explicit per-page opt-in", () => {
  it("boots the runtime at DOMContentLoaded when the page root opted in", () => {
    const source = getResumeBootstrapSource({ eventNames: ["click"] });

    expect(source).toContain("function __rxResumeAtLoad(){");
    expect(source).toContain('document.querySelector(\'[data-rx-resume-at-load="true"]\')');
    expect(source).toContain('const resume=globalThis.__RESUX_RESUME_PAGE_SCOPES__;');
    expect(source).toContain('if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",boot,{once:true});}else{boot();}');
    expect(source).not.toContain('window.addEventListener("load",boot');
    expect(source).toContain("__rxResumeAtLoad();");
  });

  it("only accepts the marker on the page root, never on a nested element", () => {
    const source = getResumeBootstrapSource({ eventNames: [] });

    expect(source).toContain('if(!marked||!marked.hasAttribute("data-rx-page"))return;');
  });

  it("does nothing when no element carries the marker", () => {
    const source = getResumeBootstrapSource({ eventNames: [] });
    const body = source.slice(source.indexOf("function __rxResumeAtLoad(){"));

    expect(body.indexOf("return;")).toBeLessThan(body.indexOf("__rxLoad()"));
  });

  it("keeps the resume-at-load code in the static bootstrap for both page variants", () => {
    const plain = getStaticResumeBootstrapSource(false, false, true);
    const deferred = getStaticResumeBootstrapSource(true, false, true);

    expect(plain).toContain("__rxResumeAtLoad();");
    expect(deferred).toContain("__rxResumeAtLoad();");
    expect(plain).toContain('if(!marked||!marked.hasAttribute("data-rx-page"))return;');
  });

  it("still schedules deferred targets at bootstrap, before any interaction", () => {
    const deferred = getStaticResumeBootstrapSource(true, false, true);
    const resumeAt = deferred.indexOf("function __rxResumeAtLoad(){");
    const schedule = deferred.indexOf("__rxScheduleDeferredTargets();");

    expect(schedule).toBeGreaterThan(-1);
    expect(schedule).toBeLessThan(resumeAt);
  });
});
