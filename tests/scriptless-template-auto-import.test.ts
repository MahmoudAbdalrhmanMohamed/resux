import { describe, expect, it } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";

const autoImports = [
  { from: ".resux/imported/shared/const.ts", name: "SHARED_VALUE" },
  { from: ".resux/imported/utils/fmt.ts", name: "fmt" },
];

function compile(source: string): string {
  return compileVueSource(source, {
    file: "/tmp/proj/.resux/server/m0.mjs",
    id: "m0",
    name: "Probe",
    autoImports,
  }).serverSource;
}

// A component with no <script setup> block still has a template, and the template can name an auto-imported export.
// The generated module must import that name and hand it to the template through the setup result, otherwise the
// template reads undefined: a plain value renders as an empty span and a call throws at render time.
describe("auto-imports in a component with no script block", () => {
  it("imports a value the template uses and exposes it to the template", () => {
    const serverSource = compile(`<template><p>{{ SHARED_VALUE }}</p></template>`);
    expect(serverSource).toContain("import { SHARED_VALUE } from");
    expect(serverSource).toMatch(/return \{[^}]*\bSHARED_VALUE\b/);
  });

  it("imports a function the template calls and exposes it to the template", () => {
    const serverSource = compile(`<template><p>{{ fmt("x") }}</p></template>`);
    expect(serverSource).toContain("import { fmt } from");
    expect(serverSource).toMatch(/return \{[^}]*\bfmt\b/);
  });
});

// The shapes that already worked must keep working.
describe("auto-imports in a component with a script block", () => {
  it("imports a name the template uses when the script never mentions it", () => {
    const serverSource = compile(`<script setup lang="ts">\nconst unused = 1;\n</script>\n<template><p>{{ SHARED_VALUE }}{{ fmt("x") }}</p></template>`);
    expect(serverSource).toContain("import { SHARED_VALUE } from");
    expect(serverSource).toContain("import { fmt } from");
    expect(serverSource).toMatch(/return \{[^}]*\bSHARED_VALUE\b[^}]*\bfmt\b/);
  });

  it("imports a name the script uses", () => {
    const serverSource = compile(`<script setup lang="ts">\nconst value = SHARED_VALUE;\n</script>\n<template><p>{{ value }}</p></template>`);
    expect(serverSource).toContain("import { SHARED_VALUE } from");
    expect(serverSource).toMatch(/return \{[^}]*\bSHARED_VALUE\b/);
  });
});
