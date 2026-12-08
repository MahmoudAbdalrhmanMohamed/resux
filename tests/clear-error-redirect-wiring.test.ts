import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";

let clientSource = "";

/**
 * The client runtime that ships to the browser, read from the built package. A redirect in clearError is only worth
 * anything if the code the browser runs carries it, so the assertion is on the emitted client source, not the source
 * file the patch edited.
 */
beforeAll(async () => {
  const packageDir = path.dirname(fileURLToPath(import.meta.resolve("resuxjs/package.json")));
  const candidates = [
    path.join(packageDir, "dist", "runtime", "client-source"),
    path.join(packageDir, "runtime", "client-source"),
  ];
  let clientDir = "";
  for (const candidate of candidates) {
    try {
      await readdir(candidate);
      clientDir = candidate;
      break;
    } catch {
      continue;
    }
  }
  expect(clientDir, "built client runtime directory").not.toBe("");
  const parts: string[] = [];
  for (const entry of (await readdir(clientDir)).filter((name) => name.endsWith(".js")).sort()) {
    parts.push(await readFile(path.join(clientDir, entry), "utf8"));
  }
  clientSource = parts.join("\n");
});

it("ships a clearError that resolves a redirect target", () => {
  expect(clientSource).toContain("function clearError(redirect)");
  expect(clientSource).toContain("function clearErrorRedirectTarget(input)");
});

it("accepts both the string and the object redirect form in the shipped client", () => {
  expect(clientSource).toContain('typeof input === "string"');
  expect(clientSource).toContain('typeof input.redirect === "string"');
});

it("navigates after clearing, and only when there is a target", () => {
  const clearErrorBody = clientSource.slice(clientSource.indexOf("function clearError(redirect)"));
  const body = clearErrorBody.slice(0, clearErrorBody.indexOf("function dispatchRuntimeErrorEvent"));
  expect(body).toContain("clearErrorRedirectTarget(redirect)");
  expect(body).toContain("navigateTo(target)");
  expect(body).toContain("if (!target || typeof location === \"undefined\") return;");
});
