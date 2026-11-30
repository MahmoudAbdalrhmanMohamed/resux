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
  expect(result).toContain('[...((customIgnores.filter(Boolean)) ?? []), "api/**", "routes/**"]');
  expect(withResuxRouteOwnership(result)).toBe(result);
});

it("adds missing rules without duplicating existing rules", () => {
  const result = withResuxRouteOwnership('export default { ignore: ["api/**"] }');
  expect(result.match(/api\/\*\*/g)).toHaveLength(1);
  expect(result).toContain('"routes/**"');
});

it("does not let later config spreads or duplicate keys undo route ownership", () => {
  const source = 'export default { ignore: ["old"], ...custom, ignore: ["current"] }';
  const result = withResuxRouteOwnership(source);
  expect(result).toContain('ignore: ["current", "api/**", "routes/**"]');
});

it("updates a local config variable without touching unrelated objects", () => {
  const source = 'const other = { ignore: [] }; const config = { ignore: [] }; export default defineNitroConfig(config);';
  const result = withResuxRouteOwnership(source);
  expect(result).toContain('const other = { ignore: [] }');
  expect(result).toContain('const config = { ignore: [ "api/**", "routes/**"] }');
});


it("preserves a trailing spread's effective ignore list without repeating the wrapper", () => {
  const source = 'export default { ignore: ["old"], ...custom }';
  const result = withResuxRouteOwnership(source);
  expect(result).toContain('ignore: [...ignore, "api/**", "routes/**"]');
  expect(withResuxRouteOwnership(result)).toBe(result);
});


it("keeps shorthand ignore properties effective and adds ownership rules once", () => {
  const result = withResuxRouteOwnership('const ignore = ["custom"]; export default { ignore };');
  expect(result).toContain('ignore: [...ignore, "api/**", "routes/**"]');
  expect(withResuxRouteOwnership(result)).toBe(result);
});

it("treats an optional computed ignore value as an empty list", () => {
  const result = withResuxRouteOwnership('export default { ignore: undefined };');
  const evaluate = new Function(result.replace('export default', 'return'));
  expect(evaluate().ignore).toEqual(["api/**", "routes/**"]);
});
