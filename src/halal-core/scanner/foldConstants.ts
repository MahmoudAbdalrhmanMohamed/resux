import ts from "typescript";

// Build-time constant folding for the Halal content scan.
//
// The scanner reads source text, so a word that is only built when the code runs
// ("ca" + "sino", atob("Y2FzaW5v"), String.fromCharCode(...)) never appears in it.
// This module evaluates such expressions without running any code: a small
// evaluator walks the TypeScript syntax tree and supports only pure string,
// number and array operations on literals and single-declaration const values.
// Whatever it can compute is handed back so the normal rules scan the result.
//
// It cannot see values that exist only at run time (environment, network, user
// input). Those stay outside what a source scan can check.

const MAX_SOURCE_CHARS = 2_000_000;
const MAX_VALUE_CHARS = 4096;
const MAX_ARRAY_ITEMS = 4096;
// Measured, not guessed: the framework's own cloudflare deploy output (.output/server/index.mjs, built from this
// repository) reaches a fold depth of 108. At 40 the framework could not deploy itself, and a project that ships a
// normal bundle would hit the same wall. 200 leaves room for a real bundle to grow while the depth bound still keeps
// the walk finite; anything past it is reported as an incomplete analysis and goes to review, which is correct.
const MAX_DEPTH = 200;
const MAX_STEPS_PER_EXPRESSION = 5_000;
const MAX_STEPS_PER_FILE = 1_000_000;
const MAX_DERIVED_CHARS_PER_FILE = 100_000;
const MAX_TEMPLATE_EXPRESSIONS = 2_000;

const SCRIPT_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", ".jsx", ".tsx"]);
const SFC_EXTENSIONS = new Set([".vue", ".astro", ".svelte", ".html", ".htm"]);

class Unfoldable extends Error {}
class FoldBudgetReached extends Error {}
type RecordLimit = (reason: string) => void;

interface ByteBox {
  bytes: Buffer;
}
type Value = string | number | boolean | Value[] | ByteBox;
type Env = ReadonlyMap<string, Value>;

const STRING_METHODS = new Set([
  "split",
  "join",
  "reverse",
  "replace",
  "replaceAll",
  "toLowerCase",
  "toUpperCase",
  "slice",
  "substring",
  "substr",
  "concat",
  "trim",
  "trimStart",
  "trimEnd",
  "repeat",
  "at",
  "charAt",
  "normalize",
  "padStart",
  "padEnd",
  "map",
  "toString",
]);

/**
 * Returns the strings that the source builds from literal-only expressions, other than
 * plain literals (the scanner already reads those). A scan that supplies a failure sink
 * receives the reasons when only part of the file could be analyzed.
 */
const SLICE_OVERLAP = 8_192;
const SLICE_CHARS = MAX_SOURCE_CHARS - SLICE_OVERLAP;

function foldInSlices(
  extension: string,
  text: string,
  onAnalyzerFailure?: (message: string) => void,
  onNote?: (message: string) => void,
): string[] {
  const found = new Set<string>();
  const limits = new Set<string>();
  let slices = 0;
  for (let start = 0; start < text.length; start += SLICE_CHARS) {
    const end = Math.min(text.length, start + MAX_SOURCE_CHARS);
    const slice = text.slice(start, end);
    slices += 1;
    try {
      const recordLimit: RecordLimit = (reason) => { limits.add(reason); };
      const derived = SCRIPT_EXTENSIONS.has(extension)
        ? foldSource(slice, extension === ".tsx" || extension === ".jsx", recordLimit)
        : SFC_EXTENSIONS.has(extension)
          ? foldSfc(slice, extension, recordLimit)
          : [];
      for (const value of derived) found.add(value);
    } catch {
      // A slice that starts or ends mid-statement may not parse; the next one covers the same characters.
      limits.add("a slice of the file could not be parsed");
    }
    if (end >= text.length) {
      break;
    }
  }
  // What the scanner did, not what it concluded: a reader must be able to see that this file was read in pieces.
  onNote?.(`analysed in ${slices} slices of a ${text.length}-character file, ${SLICE_OVERLAP} characters of overlap`);
  if (limits.size) onAnalyzerFailure?.(`some string expressions were not analyzed: ${[...limits].join("; ")}`);
  return [...found];
}

export function foldDerivedStrings(
  file: string,
  text: string,
  onAnalyzerFailure?: (message: string) => void,
  onNote?: (message: string) => void,
): string[] {
  const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
  // A built artefact carries files no source tree does: a bundled server is one minified line of several megabytes.
  // Reporting it as unanalyzed made every provider deploy a review requirement, and skipping it would be the silent
  // pass again, so it is read in slices instead - each under the budget, each overlapping the next by enough that a
  // value assembled across a cut still lands whole inside one of them. The overlap is why the slices are not
  // butt-joined: the cut is arbitrary, and a string straddling it would be invisible in both halves.
  if (text.length > MAX_SOURCE_CHARS) {
    return foldInSlices(extension, text, onAnalyzerFailure, onNote);
  }
  try {
    const limits = new Set<string>();
    const recordLimit: RecordLimit = (reason) => { limits.add(reason); };
    let found: string[] = [];
    if (SCRIPT_EXTENSIONS.has(extension)) {
      found = foldSource(text, extension === ".tsx" || extension === ".jsx", recordLimit);
    } else if (SFC_EXTENSIONS.has(extension)) {
      found = foldSfc(text, extension, recordLimit);
    }
    if (limits.size) onAnalyzerFailure?.(`some string expressions were not analyzed: ${[...limits].join("; ")}`);
    return found;
  } catch (error) {
    // A file the folder cannot analyze is a file whose assembled strings are unseen. That is never clean: it is
    // reported for review when the caller takes findings, and the scan refuses when there is nowhere to report it.
    const message = `the string expressions could not be analyzed (${describeError(error)})`;
    if (onAnalyzerFailure) {
      onAnalyzerFailure(message);
      return [];
    }
    throw new Error(
      `[resux-halal-core] Cannot scan ${file}: ${message}. `
      + "Halal Core does not skip a file it cannot analyze, because a string built at run time would go unseen.",
    );
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function foldSfc(text: string, extension: string, recordLimit: RecordLimit): string[] {
  const found = new Set<string>();
  let budget = MAX_DERIVED_CHARS_PER_FILE;
  const add = (values: string[]): void => {
    for (const value of values) {
      if (!found.has(value)) {
        if (budget <= 0) {
          recordLimit(`the file output budget is ${MAX_DERIVED_CHARS_PER_FILE} derived characters`);
          return;
        }
        found.add(value);
        budget -= value.length;
      }
    }
  };
  for (const match of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    add(foldSource(match[1] ?? "", false, recordLimit));
  }
  if (extension === ".vue" || extension === ".svelte" || extension === ".astro") {
    const expressions: string[] = [];
    for (const match of text.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      expressions.push(match[1] ?? "");
    }
    for (const match of text.matchAll(/\s(?:v-[\w:.-]+|[:@#][\w:.-]*)="([^"]*)"/g)) {
      expressions.push(match[1] ?? "");
    }
    if (expressions.slice(MAX_TEMPLATE_EXPRESSIONS).some((expression) => /[+`([]/.test(expression))) {
      recordLimit(`the analysis budget is ${MAX_TEMPLATE_EXPRESSIONS} template expressions`);
    }
    for (const expression of expressions.slice(0, MAX_TEMPLATE_EXPRESSIONS)) {
      if (/[+`([]/.test(expression)) {
        add(foldSource(`(${expression});`, false, recordLimit));
      }
    }
  }
  return [...found];
}

function foldSource(code: string, jsx: boolean, recordLimit: RecordLimit): string[] {
  const sourceFile = ts.createSourceFile(
    jsx ? "fold.tsx" : "fold.ts",
    code,
    ts.ScriptTarget.Latest,
    true,
    jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );

  const consts = new Map<string, ts.Expression>();
  const ambiguous = new Set<string>();
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      node.parent.getFirstToken(sourceFile)?.kind === ts.SyntaxKind.ConstKeyword
    ) {
      if (consts.has(node.name.text)) {
        ambiguous.add(node.name.text);
      } else {
        consts.set(node.name.text, node.initializer);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  let fileSteps = 0;
  let steps = 0;
  const tick = (depth: number): void => {
    steps += 1;
    fileSteps += 1;
    if (steps > MAX_STEPS_PER_EXPRESSION) throw new FoldBudgetReached(`the expression budget is ${MAX_STEPS_PER_EXPRESSION} steps`);
    if (fileSteps > MAX_STEPS_PER_FILE) throw new FoldBudgetReached(`the file budget is ${MAX_STEPS_PER_FILE} steps`);
    if (depth > MAX_DEPTH) throw new FoldBudgetReached(`the expression depth budget is ${MAX_DEPTH} levels`);
  };

  const limitString = (value: string): string => {
    if (value.length > MAX_VALUE_CHARS) {
      throw new FoldBudgetReached(`the expression output budget is ${MAX_VALUE_CHARS} result characters`);
    }
    return value;
  };
  const toText = (value: Value): string => {
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      return String(value);
    }
    if (Array.isArray(value)) {
      return limitString(value.map(toText).join(","));
    }
    throw new Unfoldable("buffer");
  };
  const asString = (value: Value): string => {
    if (typeof value !== "string") {
      throw new Unfoldable("not string");
    }
    return value;
  };
  const asNumber = (value: Value): number => {
    if (typeof value !== "number") {
      throw new Unfoldable("not number");
    }
    return value;
  };
  const asArray = (value: Value): Value[] => {
    if (!Array.isArray(value)) {
      throw new Unfoldable("not array");
    }
    return value;
  };
  const arrayOf = (items: Value[]): Value[] => {
    if (items.length > MAX_ARRAY_ITEMS) {
      throw new FoldBudgetReached(`the array budget is ${MAX_ARRAY_ITEMS} elements`);
    }
    return items;
  };

  const safeRegExp = (literal: string): RegExp => {
    const slash = literal.lastIndexOf("/");
    const source = literal.slice(1, slash);
    const flags = literal.slice(slash + 1);
    // Only plain literal patterns: no groups, alternation or quantifiers, so matching
    // cannot backtrack catastrophically.
    if (!/^(?:[^()|*+?{}\\[\]]|\\[.\-/\\^$]|\[[^\]\\]*\])*$/.test(source)) {
      throw new Unfoldable("regex");
    }
    if (!/^[gi]*$/.test(flags)) {
      throw new Unfoldable("regex flags");
    }
    return new RegExp(source, flags);
  };

  const evaluate = (node: ts.Node, env: Env, depth: number): Value => {
    tick(depth);
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node)
    ) {
      return evaluate(node.expression, env, depth + 1);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return node.text;
    }
    if (ts.isNumericLiteral(node)) {
      return Number(node.text);
    }
    if (node.kind === ts.SyntaxKind.TrueKeyword) {
      return true;
    }
    if (node.kind === ts.SyntaxKind.FalseKeyword) {
      return false;
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken) {
      return -asNumber(evaluate(node.operand, env, depth + 1));
    }
    if (ts.isIdentifier(node)) {
      const local = env.get(node.text);
      if (local !== undefined) {
        return local;
      }
      const initializer = consts.get(node.text);
      if (ambiguous.has(node.text) || initializer === undefined) {
        throw new Unfoldable("free identifier");
      }
      return evaluate(initializer, env, depth + 1);
    }
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text;
      for (const span of node.templateSpans) {
        result += toText(evaluate(span.expression, env, depth + 1)) + span.literal.text;
        limitString(result);
      }
      return limitString(result);
    }
    if (ts.isBinaryExpression(node)) {
      const left = evaluate(node.left, env, depth + 1);
      const right = evaluate(node.right, env, depth + 1);
      switch (node.operatorToken.kind) {
        case ts.SyntaxKind.PlusToken:
          return typeof left === "number" && typeof right === "number"
            ? left + right
            : limitString(toText(left) + toText(right));
        case ts.SyntaxKind.MinusToken:
          return asNumber(left) - asNumber(right);
        case ts.SyntaxKind.AsteriskToken:
          return asNumber(left) * asNumber(right);
        case ts.SyntaxKind.SlashToken:
          return asNumber(left) / asNumber(right);
        case ts.SyntaxKind.PercentToken:
          return asNumber(left) % asNumber(right);
        default:
          throw new Unfoldable("operator");
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      const items: Value[] = [];
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) {
          const spread = evaluate(element.expression, env, depth + 1);
          if (typeof spread === "string") {
            items.push(...[...spread]);
          } else {
            items.push(...asArray(spread));
          }
        } else if (ts.isOmittedExpression(element)) {
          throw new Unfoldable("hole");
        } else {
          items.push(evaluate(element, env, depth + 1));
        }
        arrayOf(items);
      }
      return items;
    }
    if (ts.isElementAccessExpression(node)) {
      const target = evaluate(node.expression, env, depth + 1);
      const index = asNumber(evaluate(node.argumentExpression, env, depth + 1));
      if (typeof target === "string") {
        return target.charAt(index);
      }
      const item = asArray(target)[index];
      if (item === undefined) {
        throw new Unfoldable("range");
      }
      return item;
    }
    if (ts.isCallExpression(node)) {
      return evaluateCall(node, env, depth);
    }
    throw new Unfoldable("unsupported");
  };

  const evaluateArguments = (node: ts.CallExpression, env: Env, depth: number): Value[] => {
    const values: Value[] = [];
    for (const argument of node.arguments) {
      if (ts.isSpreadElement(argument)) {
        values.push(...asArray(evaluate(argument.expression, env, depth + 1)));
      } else if (ts.isRegularExpressionLiteral(argument)) {
        throw new Unfoldable("regex argument");
      } else {
        values.push(evaluate(argument, env, depth + 1));
      }
      arrayOf(values);
    }
    return values;
  };

  const fromCodes = (codes: Value[], point: boolean): string => {
    let result = "";
    for (const code of codes) {
      const number = asNumber(code);
      if (!Number.isInteger(number) || number < 0 || number > 0x10ffff || (!point && number > 0xffff)) {
        throw new Unfoldable("code");
      }
      result += point ? String.fromCodePoint(number) : String.fromCharCode(number);
      limitString(result);
    }
    return result;
  };

  // Regex literals are only used by replace()/replaceAll() on literal text; handle them
  // before evaluation so the argument check above can stay strict.
  const evaluateWithRegex = (node: ts.CallExpression, env: Env, depth: number): Value | null => {
    const callee = node.expression;
    if (
      !ts.isPropertyAccessExpression(callee) ||
      (callee.name.text !== "replace" && callee.name.text !== "replaceAll") ||
      node.arguments.length !== 2 ||
      !ts.isRegularExpressionLiteral(node.arguments[0] as ts.Expression)
    ) {
      return null;
    }
    const target = asString(evaluate(callee.expression, env, depth + 1));
    const replacement = asString(evaluate(node.arguments[1] as ts.Expression, env, depth + 1));
    const pattern = safeRegExp((node.arguments[0] as ts.RegularExpressionLiteral).text);
    if (callee.name.text === "replaceAll" && !pattern.global) {
      throw new Unfoldable("replaceAll flags");
    }
    return limitString(target.replace(pattern, () => replacement));
  };

  const evaluateCall = (node: ts.CallExpression, env: Env, depth: number): Value => {
    const regexResult = evaluateWithRegex(node, env, depth);
    if (regexResult !== null) {
      return regexResult;
    }
    const callee = node.expression;
    if (ts.isIdentifier(callee)) {
      const args = evaluateArguments(node, env, depth);
      const first = args[0];
      switch (callee.text) {
        case "atob":
          return limitString(Buffer.from(asString(first as Value), "base64").toString("latin1"));
        case "decodeURIComponent":
          return limitString(decodeURIComponent(asString(first as Value)));
        case "unescape":
          return limitString(unescape(asString(first as Value)));
        case "String":
          return limitString(toText(first as Value));
        case "Number":
          return Number(toText(first as Value));
        case "parseInt":
          return parseInt(asString(first as Value), args[1] === undefined ? undefined : asNumber(args[1]));
        default:
          throw new Unfoldable("function");
      }
    }
    if (!ts.isPropertyAccessExpression(callee)) {
      throw new Unfoldable("call");
    }
    const name = callee.name.text;
    if (ts.isIdentifier(callee.expression)) {
      const owner = callee.expression.text;
      if (owner === "String" && (name === "fromCharCode" || name === "fromCodePoint") && !env.has("String")) {
        return fromCodes(evaluateArguments(node, env, depth), name === "fromCodePoint");
      }
      if (owner === "Buffer" && name === "from" && !env.has("Buffer")) {
        const args = evaluateArguments(node, env, depth);
        const source = args[0] as Value;
        const encoding = args[1] === undefined ? "utf8" : asString(args[1]);
        if (!["utf8", "utf-8", "base64", "hex", "latin1", "binary", "ascii"].includes(encoding)) {
          throw new Unfoldable("encoding");
        }
        if (typeof source === "string") {
          return { bytes: Buffer.from(source, encoding as BufferEncoding) };
        }
        return { bytes: Buffer.from(asArray(source).map(asNumber)) };
      }
      if (owner === "Array" && name === "from" && !env.has("Array")) {
        const args = evaluateArguments(node, env, depth);
        const source = args[0] as Value;
        return arrayOf(typeof source === "string" ? [...source] : [...asArray(source)]);
      }
    }

    const target = evaluate(callee.expression, env, depth + 1);
    if (typeof target === "object" && !Array.isArray(target)) {
      if (name === "toString") {
        const encoding = node.arguments.length === 0 ? "utf8" : asString(evaluate(node.arguments[0] as ts.Expression, env, depth + 1));
        if (!["utf8", "utf-8", "base64", "hex", "latin1", "binary", "ascii"].includes(encoding)) {
          throw new Unfoldable("encoding");
        }
        return limitString(target.bytes.toString(encoding as BufferEncoding));
      }
      throw new Unfoldable("buffer method");
    }
    if (!STRING_METHODS.has(name)) {
      throw new Unfoldable("method");
    }
    if (name === "map") {
      const items = asArray(target);
      const fn = node.arguments[0];
      if (!fn || !ts.isArrowFunction(fn) || fn.parameters.length < 1 || fn.body === undefined) {
        throw new Unfoldable("map callback");
      }
      const parameter = fn.parameters[0];
      if (!parameter || !ts.isIdentifier(parameter.name) || fn.parameters.length > 1 || ts.isBlock(fn.body)) {
        throw new Unfoldable("map callback");
      }
      const parameterName = parameter.name.text;
      return arrayOf(
        items.map((item) => evaluate(fn.body, new Map([...env, [parameterName, item]]), depth + 1)),
      );
    }
    const args = evaluateArguments(node, env, depth);
    return applyMethod(target, name, args);
  };

  const applyMethod = (target: Value, name: string, args: Value[]): Value => {
    if (Array.isArray(target)) {
      if (name === "reverse") {
        return [...target].reverse();
      }
      if (name === "join") {
        return limitString(target.map(toText).join(args[0] === undefined ? "," : asString(args[0])));
      }
      if (name === "slice") {
        return arrayOf(target.slice(args[0] === undefined ? undefined : asNumber(args[0]), args[1] === undefined ? undefined : asNumber(args[1])));
      }
      if (name === "concat") {
        return arrayOf(target.concat(...args.map((item) => (Array.isArray(item) ? item : [item]))));
      }
      if (name === "at") {
        const item = target.at(asNumber(args[0] as Value));
        if (item === undefined) {
          throw new Unfoldable("range");
        }
        return item;
      }
      throw new Unfoldable("array method");
    }
    const text = asString(target);
    switch (name) {
      case "split": {
        const separator = asString(args[0] as Value);
        return arrayOf(text.split(separator, MAX_ARRAY_ITEMS + 1));
      }
      case "replace":
      case "replaceAll": {
        const pattern = args[0] as Value;
        const replacement = asString(args[1] as Value);
        if (typeof pattern !== "string") {
          throw new Unfoldable("pattern");
        }
        return limitString(name === "replace" ? text.replace(pattern, () => replacement) : text.replaceAll(pattern, () => replacement));
      }
      case "toLowerCase":
        return text.toLowerCase();
      case "toUpperCase":
        return text.toUpperCase();
      case "slice":
        return text.slice(args[0] === undefined ? undefined : asNumber(args[0]), args[1] === undefined ? undefined : asNumber(args[1]));
      case "substring":
        return text.substring(asNumber(args[0] as Value), args[1] === undefined ? undefined : asNumber(args[1]));
      case "substr":
        return text.substr(asNumber(args[0] as Value), args[1] === undefined ? undefined : asNumber(args[1]));
      case "concat":
        return limitString(text.concat(...args.map(toText)));
      case "trim":
        return text.trim();
      case "trimStart":
        return text.trimStart();
      case "trimEnd":
        return text.trimEnd();
      case "repeat": {
        const count = asNumber(args[0] as Value);
        if (!Number.isInteger(count) || count < 0) throw new Unfoldable("invalid repeat count");
        if (count * text.length > MAX_VALUE_CHARS) {
          throw new FoldBudgetReached(`the expression output budget is ${MAX_VALUE_CHARS} result characters`);
        }
        return text.repeat(count);
      }
      case "at":
        return text.at(asNumber(args[0] as Value)) ?? "";
      case "charAt":
        return text.charAt(asNumber(args[0] as Value));
      case "normalize":
        return text.normalize((args[0] === undefined ? "NFC" : asString(args[0])) as "NFC");
      case "padStart":
      case "padEnd": {
        const length = asNumber(args[0] as Value);
        if (length > MAX_VALUE_CHARS) {
          throw new FoldBudgetReached(`the expression output budget is ${MAX_VALUE_CHARS} result characters`);
        }
        const fill = args[1] === undefined ? " " : asString(args[1]);
        return name === "padStart" ? text.padStart(length, fill) : text.padEnd(length, fill);
      }
      case "toString":
        return text;
      default:
        throw new Unfoldable("method");
    }
  };

  const derived = new Set<string>();
  let derivedChars = 0;
  // One candidate expression: true when the whole expression folded, so its parts are inputs rather than separate
  // results, and true when a budget stopped the walk at this node. Either way the children are not visited.
  const visitCandidate = (node: ts.Node): boolean => {
    if (derivedChars > MAX_DERIVED_CHARS_PER_FILE) {
      recordLimit(`the file output budget is ${MAX_DERIVED_CHARS_PER_FILE} derived characters`);
      return true;
    }
    if (fileSteps > MAX_STEPS_PER_FILE) {
      recordLimit(`the file budget is ${MAX_STEPS_PER_FILE} steps`);
      return true;
    }
    steps = 0;
    try {
      const value = evaluate(node, new Map(), 0);
      const text = typeof value === "string" ? value : Array.isArray(value) ? value.map(toText).join("") : null;
      if (!text || !limitString(text)) return false;
      if (!derived.has(text)) {
        derived.add(text);
        derivedChars += text.length;
      }
      return true;
    } catch (error) {
      if (error instanceof FoldBudgetReached) recordLimit(error.message);
      // Not foldable: look at the parts.
      return false;
    }
  };

  const visit = (node: ts.Node): void => {
    const candidate =
      ts.isBinaryExpression(node) ||
      ts.isTemplateExpression(node) ||
      ts.isCallExpression(node) ||
      ts.isElementAccessExpression(node);
    if (!candidate || !visitCandidate(node)) ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...derived];
}
