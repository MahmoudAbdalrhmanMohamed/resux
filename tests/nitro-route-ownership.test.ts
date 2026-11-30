import { expect, it } from "vitest";
import { withResuxRouteOwnership } from "../src/nitro-route-ownership.js";

it("preserves comments, quoted keys, trailing commas and nested arrays", () => {
  const source = `// ignore: ["do not edit"]
export default defineNitroConfig({ nested: { ignore: ["nested"] }, "ignore": ["./plugins/**", /* keep ] */], plugins: [] });`;
  const result = withResuxRouteOwnership(source);
  expect(result).toContain('// ignore: ["do not edit"]');
  expect(result).toContain('nested: { ignore: ["nested"] }');
  expect(result).toContain('/* keep ] */ "api/**", "routes/**"');
  expect(withResuxRouteOwnership(result)).toBe(result);
});

it("keeps computed ignore expressions and is idempotent", () => {
  const source = 'export default { ignore: customIgnores.filter(Boolean), plugins: [] }';
  const result = withResuxRouteOwnership(source);
  expect(result).toContain('[...(customIgnores.filter(Boolean)), "api/**", "routes/**"]');
  expect(withResuxRouteOwnership(result)).toBe(result);
});

it("adds missing rules without duplicating existing rules", () => {
  const result = withResuxRouteOwnership('export default { ignore: ["api/**"] }');
  expect(result.match(/api\/\*\*/g)).toHaveLength(1);
  expect(result).toContain('"routes/**"');
});
