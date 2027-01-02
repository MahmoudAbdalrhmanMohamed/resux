import { describe, expect, it } from "vitest";
import { getClientRuntimeSource } from "../src/runtime/index.js";

// A keyed v-if block inside a transition group. When the condition is false the block holds no children, so the patch
// must report no keys - the shape the server sends. Reporting the child keys instead told patchTransitionGroup that the
// outgoing child was still present, so nothing was removed: the element was rewritten to the empty render with no leave
// transition and no unmountVueIslands on the child (a leak, not a missed animation).
//
// A condition is an expression, so it can be impure. Evaluating it twice - once for the keys, once inside the render -
// can take one branch for the keys and the other for the value, which describes a block that never existed. The patch
// evaluates once and hands the answer to renderNode.

function extractFunction(source: string, name: string): string {
  const start = source.indexOf("function " + name + "(");
  if (start < 0) throw new Error("missing function " + name);
  let parens = 0;
  let cursor = start + "function ".length + name.length;
  for (; cursor < source.length; cursor += 1) {
    if (source[cursor] === "(") parens += 1;
    else if (source[cursor] === ")") {
      parens -= 1;
      if (parens === 0) break;
    }
  }
  let depth = 0;
  for (let index = source.indexOf("{", cursor); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error("unbalanced function " + name);
}

const source = getClientRuntimeSource();

const STUBS = [
  "function stringifyValue(value) { return value === null || value === undefined ? '' : String(value); }",
  "const BLOCK_WRAPPER_PATTERN = /^$^/;",
  "function sanitizeHtml(value) { return value; }",
  "function isClientComponentTag() { return false; }",
  "function clientChildProps() { return {}; }",
  "function nativeAttributeName(node, name) { return name; }",
  "function isFalseBooleanAttributeValue() { return false; }",
  "function stringifyAttributeValue(name, value) { return String(value); }",
  "function normalizeTransitionBoundaryTagName(tag) { return tag; }",
  "function normalizeClientTransitionName(name) { return name; }",
  "function normalizeClientTeleportPatchTarget(value) { return value; }",
  "function isClientTeleportBooleanEnabled() { return false; }",
  "function escapeHtml(value) { return String(value); }",
  "function warnObjectForExpression() {}",
  "function renderElement() { return '<span class=\"child\">x</span>'; }",
  "function wrapRenderedBlock(tag, scopeId, blockId, rendered) { return 'BLOCK[' + blockId + ']' + rendered; }",
  "let clientRenderInFor = false;",
].join("\n");

interface CollectHarness {
  collectPatches: (
    nodes: unknown[],
    scope: Record<string, unknown>,
    locals: Record<string, unknown>,
    patches: Array<Record<string, unknown>>,
    styleScopeId: string,
    scopeId: string,
    moduleId: string,
  ) => void;
  calls: () => number;
  resolvedIfSeen: Array<boolean | undefined>;
}

function buildCollectPatches(): CollectHarness {
  const body = [
    "let __calls = 0; const __resolved = [];",
    STUBS,
    "function evaluateExpression(expression, scope) { __calls += 1; return scope[expression]; }",
    "function renderNode(node, scope, locals, styleScopeId, scopeId, moduleId, resolvedIf) { __resolved.push(resolvedIf); return 'BLOCK[' + node.if.blockId + ']'; }",
    extractFunction(source, "blockChildKeys"),
    extractFunction(source, "collectPatches"),
    "return { collectPatches: collectPatches, calls: () => __calls, resolvedIfSeen: __resolved };",
  ].join("\n");
  return new Function(body)() as CollectHarness;
}

function patchFor(show: boolean) {
  const harness = buildCollectPatches();
  const patches: Array<Record<string, unknown>> = [];
  harness.collectPatches(
    [
      {
        type: "element",
        tag: "div",
        attrs: [{ name: "key", kind: "static", value: "a" }],
        if: { blockId: "block-1", expression: "show" },
        children: [],
      },
    ],
    { show },
    {},
    patches,
    "s1",
    "s1",
    "m1",
  );
  return { patch: patches[0], harness };
}

function buildRenderNode(): { renderNode: (...args: unknown[]) => string; count: () => number } {
  const body = [
    "let __count = 0;",
    STUBS,
    "function evaluateExpression(expression, scope) { __count += 1; return scope[expression]; }",
    extractFunction(source, "renderNode"),
    "return { renderNode: renderNode, count: () => __count };",
  ].join("\n");
  return new Function(body)() as { renderNode: (...args: unknown[]) => string; count: () => number };
}

describe("client: a keyed v-if block reports its children's keys only when the branch is taken", () => {
  it("reports no keys when the condition is false", () => {
    const { patch } = patchFor(false);
    expect(patch.type).toBe("block");
    expect(patch.keys).toEqual([]);
  });

  it("still reports the key when the condition is true", () => {
    const { patch } = patchFor(true);
    expect(patch.keys).toEqual(["a"]);
  });

  it("evaluates the condition once and hands the answer to the render", () => {
    const { patch, harness } = patchFor(false);
    expect(harness.calls(), "the condition should be evaluated once, not once per use").toBe(1);
    expect(harness.resolvedIfSeen).toEqual([false]);
    expect(patch.value).toBe("BLOCK[block-1]");
  });

  it("renderNode uses a resolved condition instead of evaluating it again", () => {
    const harness = buildRenderNode();
    const node = { type: "element", tag: "div", if: { blockId: "b", expression: "show" } };

    harness.renderNode(node, { show: true }, {}, "s1", "s1", "m1", false);
    expect(harness.count(), "a resolved condition must not be evaluated again").toBe(0);

    harness.renderNode(node, { show: true }, {}, "s1", "s1", "m1");
    expect(harness.count(), "without a resolved condition it evaluates once").toBe(1);
  });
});
