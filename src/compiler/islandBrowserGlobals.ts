import { parse as parseSfc } from "@vue/compiler-sfc";
import ts from "typescript";

/**
 * Browser globals whose value differs between the server and the browser. An island that reads one while it sets up,
 * or in a computed getter, renders different markup on the two sides, and after server rendering that is a hydration
 * mismatch Vue does not repair for classes and attributes in production.
 */
const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "screen",
  "matchMedia",
  "innerWidth",
  "innerHeight",
  "devicePixelRatio",
]);

export interface IslandBrowserGlobalRead {
  name: string;
  line: number;
}

/** True when the identifier is a use of the global and not a property name, a key or a declaration. */
function isGlobalReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isParameter(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) return false;
  return true;
}

/**
 * Finds the reads that run during the island's first render: the top level of its script, and a computed getter. A read
 * inside any other function is not flagged, because that function runs on an event or a lifecycle hook, which the
 * server never runs. This is a heuristic and says so in the warning.
 */
export function findIslandBrowserGlobalReads(scriptSource: string): IslandBrowserGlobalRead[] {
  const file = ts.createSourceFile("island.ts", scriptSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const reads: IslandBrowserGlobalRead[] = [];

  const visit = (node: ts.Node, runsAtFirstRender: boolean): void => {
    if (ts.isIdentifier(node) && runsAtFirstRender && BROWSER_GLOBALS.has(node.text) && isGlobalReference(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      reads.push({ name: node.text, line });
    }
    if (ts.isFunctionLike(node)) {
      const parent = node.parent;
      const isComputedGetter = parent !== undefined
        && ts.isCallExpression(parent)
        && ts.isIdentifier(parent.expression)
        && parent.expression.text === "computed"
        && parent.arguments[0] === node;
      ts.forEachChild(node, (child) => visit(child, isComputedGetter && runsAtFirstRender));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, runsAtFirstRender));
  };

  visit(file, true);
  return reads;
}

/** The script of an island's .vue source, setup and plain blocks together, or an empty string when it has none. */
export function readIslandScript(source: string, filename: string): { content: string; lineOffset: number } {
  const { descriptor } = parseSfc(source, { filename });
  const block = descriptor.scriptSetup ?? descriptor.script;
  return block ? { content: block.content, lineOffset: block.loc.start.line - 1 } : { content: "", lineOffset: 0 };
}

export function describeIslandBrowserGlobalReads(
  islandName: string,
  file: string,
  source: string,
): string | null {
  const script = readIslandScript(source, file);
  const reads = findIslandBrowserGlobalReads(script.content);
  if (reads.length === 0) return null;
  const places = [...new Map(reads.map((read) => [`${read.name}:${read.line}`, read])).values()]
    .map((read) => `${read.name} (${file}:${read.line + script.lineOffset})`)
    .join(", ");
  return (
    `[resux] Warning: the island "${islandName}" reads a browser global while it sets up: ${places}. The island is rendered on the server, where `
    + `that global does not exist, so its first render can differ from the browser's and Vue does not repair a class or attribute mismatch in production. `
    + `Read it in onMounted instead, or mark the island client-only: <VueIsland name="${islandName}" client-only>. This check looks at the top level of the script and at computed getters only.`
  );
}
