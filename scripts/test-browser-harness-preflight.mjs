// The browser harness's resume preflight, tested in both directions.
//
// The preflight exists because a run on a machine where the client runtime never attaches produced ten red interaction
// cases that read as a broken framework. The property it has to hold is two-sided, and both sides are checked here:
//
// - an environment that cannot run the page's scripts is a setup failure (HARNESS_SETUP_EXIT_CODE, 78): no check ran,
//   so nothing in the job is a verdict on the code;
// - a runtime that is reachable and still does nothing is the code, and stays red - a preflight that swallowed that
//   would turn a real hydration defect into a silent skip.
//
// It builds two apps and spawns one child, so it is not in the browser chain: run it when the harness changes.
//   node scripts/test-browser-harness-preflight.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { assertResumeWorks, HARNESS_SETUP_EXIT_CODE, startBrowserApp } from "./browser-harness.mjs";

const repoRoot = process.cwd();
const harnessPath = path.join(repoRoot, "scripts", "browser-harness.mjs");
const files = { "pages/index.vue": "<template><main><h1 id=\"home\">home</h1></main></template>\n" };

let failed = false;
function check(label, ok, detail) {
  if (ok) {
    console.log(`[harness-preflight] ok: ${label}`);
    return;
  }
  failed = true;
  const suffix = detail ? ` - ${detail}` : "";
  console.error(`[harness-preflight] FAILED: ${label}${suffix}`);
}

// 1. A real app passes the preflight, and the same function refuses a context that cannot run scripts. Both run
//    against one build, so this case costs one harness start rather than two.
{
  const app = await startBrowserApp(files, "");
  try {
    check("a real app resumes, so the harness returns", true);
    let refused = null;
    try {
      await assertResumeWorks(app.browser, app.port, { context: { javaScriptEnabled: false } });
    } catch (error) {
      refused = error;
    }
    check("a context that runs no page scripts is refused", refused !== null, "the preflight passed with JavaScript off");
    check(
      "and the refusal says no check is a verdict",
      /no page script at all/.test(refused?.detail ?? "") && /says nothing about the code/.test(refused?.detail ?? ""),
      refused?.detail,
    );
    check(
      "and it is a setup failure, not a red",
      refused?.stage === "resume",
      `stage: ${refused?.stage ?? "none"}`,
    );
  } finally {
    await app.close(true);
  }
}

// 2. The environment case end to end: the harness must exit with the setup code, not with a failure.
{
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { startBrowserApp } from ${JSON.stringify(harnessPath)};
       const app = await startBrowserApp(${JSON.stringify(files)}, "", { probeContext: { javaScriptEnabled: false } });
       console.log("HARNESS-RETURNED", app.port);`,
    ],
    { cwd: repoRoot, encoding: "utf8", timeout: 600_000 },
  );
  const output = `${child.stdout ?? ""}\n${child.stderr ?? ""}`;
  check("a browser that runs no scripts exits with the setup code", child.status === HARNESS_SETUP_EXIT_CODE, `exit ${child.status}`);
  check("and it does not return an app to check against", !output.includes("HARNESS-RETURNED"));
  check(
    "and it says so in the setup-failure shape",
    /setup failed at resume/.test(output) && /no check ran/.test(output),
    output.trim().split("\n").slice(-4).join(" | "),
  );
}

// 3. The defect case: a probe page whose button does nothing must be red, never a setup failure. This is the side that
//    keeps a real hydration defect from becoming a silent skip.
{
  const brokenProbe = `<script setup lang="ts">
const count = ref(0)
</script>
<template><main><button id="resume-probe">{{ count }}</button></main></template>
`;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { startBrowserApp } from ${JSON.stringify(harnessPath)};
       const app = await startBrowserApp(${JSON.stringify(files)}, "", { probeSource: ${JSON.stringify(brokenProbe)} });
       console.log("HARNESS-RETURNED", app.port);`,
    ],
    { cwd: repoRoot, encoding: "utf8", timeout: 600_000 },
  );
  const output = `${child.stdout ?? ""}\n${child.stderr ?? ""}`;
  check("a page that ignores the click fails the run", child.status !== 0, `exit ${child.status}`);
  check("and it is not the setup code", child.status !== HARNESS_SETUP_EXIT_CODE, `exit ${child.status}`);
  check("and it does not return an app to check against", !output.includes("HARNESS-RETURNED"));
  check(
    "and it says the runtime was reachable, so this is the app",
    /two clicks did not change it/.test(output) && /this is the app, not the machine/.test(output),
    output.trim().split("\n").slice(-4).join(" | "),
  );
}

if (failed) {
  console.error("\n[harness-preflight] the resume preflight does not hold both ways.");
  process.exitCode = 1;
} else {
  console.log("\n[harness-preflight] the resume preflight holds in both directions.");
}
