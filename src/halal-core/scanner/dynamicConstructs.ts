import ts from "typescript";

// Flags code that builds or runs text the scanner cannot compute at build
// time: eval, new Function, import() of a data URL, and decoders such as
// atob, String.fromCharCode or Buffer.from(..., "base64") on values that only
// exist at run time. Literal-only versions are already decoded and scanned by
// foldConstants, so they are not flagged again here. Each finding becomes a
// review-required rule hit; it narrows the run-time gap but never closes it.

const MAX_SOURCE_CHARS = 2_000_000;
const MAX_SNIPPET_CHARS = 120;
const SCRIPT_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs", ".mts", ".cts", ".jsx", ".tsx"]);
const SFC_EXTENSIONS = new Set([".vue", ".astro", ".svelte", ".html", ".htm"]);

export interface DynamicConstructFinding {
  file: string;
  construct: string;
  snippet: string;
}

/**
 * Returns the constructs in the file whose text cannot be computed at build
 * time. Never throws; returns [] on any parse problem.
 */
export function findDynamicConstructs(
  file: string,
  text: string,
  onAnalyzerFailure?: (message: string) => void,
): DynamicConstructFinding[] {
  try {
    const extension = file.slice(file.lastIndexOf(".")).toLowerCase();
    if (text.length > MAX_SOURCE_CHARS) {
      return [];
    }
    if (SCRIPT_EXTENSIONS.has(extension)) {
      return findInSource(file, text, extension === ".tsx" || extension === ".jsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    }
    if (SFC_EXTENSIONS.has(extension)) {
      const findings: DynamicConstructFinding[] = [];
      for (const match of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
        findings.push(...findInSource(file, match[1] ?? "", ts.ScriptKind.TS));
      }
      return findings;
    }
  } catch (error) {
    // A file the check cannot analyze is a file whose run-time-built strings are unseen. Never clean: reported for
    // review when the caller takes findings, refused when there is nowhere to report it.
    const message = `the code could not be analyzed for run-time-built strings (${describeError(error)})`;
    if (onAnalyzerFailure) {
      onAnalyzerFailure(message);
      return [];
    }
    throw new Error(
      `[resux-halal-core] Cannot scan ${file}: ${message}. `
      + "Halal Core does not skip a file it cannot analyze, because a string built at run time would go unseen.",
    );
  }
  return [];
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findInSource(file: string, code: string, kind: ts.ScriptKind): DynamicConstructFinding[] {
  const sourceFile = ts.createSourceFile(
    kind === ts.ScriptKind.TSX ? "find.tsx" : "find.ts",
    code,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );

  // Single-declaration const values, so a decoder on a literal const is not
  // flagged: foldConstants already decoded and scanned it.
  const consts = new Map<string, ts.Expression>();
  const ambiguous = new Set<string>();
  const collectConsts = (node: ts.Node): void => {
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
    ts.forEachChild(node, collectConsts);
  };
  collectConsts(sourceFile);

  const isFoldable = (node: ts.Expression, depth: number): boolean => {
    if (depth > 12) {
      return false;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isNumericLiteral(node)) {
      return true;
    }
    if (ts.isParenthesizedExpression(node)) {
      return isFoldable(node.expression, depth + 1);
    }
    if (ts.isTemplateExpression(node)) {
      return node.templateSpans.every((span) => isFoldable(span.expression, depth + 1));
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return isFoldable(node.left, depth + 1) && isFoldable(node.right, depth + 1);
    }
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.every((element) => ts.isExpression(element) && isFoldable(element, depth + 1));
    }
    if (ts.isIdentifier(node) && consts.has(node.text) && !ambiguous.has(node.text)) {
      return isFoldable(consts.get(node.text)!, depth + 1);
    }
    return false;
  };

  const findings: DynamicConstructFinding[] = [];
  const seen = new Set<string>();
  const add = (node: ts.Node, construct: string): void => {
    const key = `${node.getStart(sourceFile)}:${construct}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    const snippet = node.getText(sourceFile).replace(/\s+/g, " ").slice(0, MAX_SNIPPET_CHARS);
    findings.push({ file, construct, snippet });
  };

  const isRunTimeDecode = (arg: ts.Expression | undefined): boolean => arg !== undefined && !isFoldable(arg, 0);

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression;
      if (ts.isIdentifier(expression) && expression.text === "eval") {
        add(node, "eval(...)");
      }
      if (ts.isPropertyAccessExpression(expression) && expression.name.text === "eval") {
        add(node, "eval(...)");
      }
      if (expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && arg.text.startsWith("data:")) {
          add(node, 'import("data:...")');
        } else if (arg && ts.isTemplateExpression(arg) && arg.head.text.startsWith("data:")) {
          add(node, "import(`data:...`)");
        }
      }
      // ["ca", "sino"].join("") is folded and scanned. The same call with one run-time element is text the scanner
      // cannot compute: the fold gives up, nothing matches, and the file reads clean. Flag the construct instead, so
      // an unfoldable join is a review finding rather than an absence of evidence.
      if (ts.isPropertyAccessExpression(expression) && expression.name.text === "join") {
        // The array is usually in a const one line up: `const parts = [a, "li"]; return parts.join("")`.
        const receiver = expression.expression;
        const array = ts.isArrayLiteralExpression(receiver)
          ? receiver
          : ts.isIdentifier(receiver) && consts.has(receiver.text) && !ambiguous.has(receiver.text)
            ? consts.get(receiver.text)
            : undefined;
        if (
          array &&
          ts.isArrayLiteralExpression(array) &&
          array.elements.some((element) => !ts.isExpression(element) || !isFoldable(element, 0))
        ) {
          add(node, "an array joined into text with a value the scanner cannot compute");
        }
      }
      if (ts.isIdentifier(expression) && expression.text === "atob" && isRunTimeDecode(node.arguments[0])) {
        add(node, "atob() on a value the scanner cannot compute");
      }
      if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "fromCharCode" &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === "String" &&
        node.arguments.some((arg) => !isFoldable(arg, 0))
      ) {
        add(node, "String.fromCharCode() on a value the scanner cannot compute");
      }
      if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === "from" &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === "Buffer"
      ) {
        const first = node.arguments[0];
        const encoding = node.arguments[1];
        if (
          first &&
          encoding &&
          ts.isStringLiteral(encoding) &&
          /^(base64|base64url|hex)$/i.test(encoding.text) &&
          !isFoldable(first, 0)
        ) {
          add(node, `Buffer.from() decoding ${encoding.text} from a value the scanner cannot compute`);
        }
      }
    }
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
      add(node, "new Function(...)");
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}
