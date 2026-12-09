import { parse as parseSfc, type SFCScriptBlock } from "@vue/compiler-sfc";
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

/** A name in a type position is a type, not a read: `defineProps<{ location: string }>()` reads nothing. */
function isInTypePosition(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isTypeNode(current)) return true;
    if (ts.isStatement(current) || ts.isSourceFile(current)) return false;
    current = current.parent;
  }
  return false;
}

/**
 * Names the script declares anywhere: a local, a prop, a parameter, an import. A local called `location` or a prop
 * called `window` is not the browser's, and flagging it would teach people to ignore the warning. The cost is that one
 * declaration silences that name for the whole script, which the docs state as a limit.
 */
function collectDeclaredNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const add = (name: ts.Node | undefined): void => {
    if (!name) return;
    if (ts.isIdentifier(name)) {
      names.add(name.text);
      return;
    }
    ts.forEachChild(name, add);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) add(node.name);
    if (
      ts.isFunctionDeclaration(node)
      || ts.isClassDeclaration(node)
      || ts.isInterfaceDeclaration(node)
      || ts.isTypeAliasDeclaration(node)
      || ts.isEnumDeclaration(node)
    ) {
      add(node.name);
    }
    if (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node)) add(node.name);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/**
 * Finds the reads that run during the island's first render: the top level of its script, and a computed getter. A read
 * inside any other function is not flagged, because that function runs on an event or a lifecycle hook, which the
 * server never runs. This is a heuristic, and the docs list what it misses.
 */
export function findIslandBrowserGlobalReads(scriptSource: string, lineOffset = 0): IslandBrowserGlobalRead[] {
  const file = ts.createSourceFile("island.ts", scriptSource, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const declared = collectDeclaredNames(file);
  const reads: IslandBrowserGlobalRead[] = [];

  const visit = (node: ts.Node, runsAtFirstRender: boolean): void => {
    if (
      ts.isIdentifier(node)
      && runsAtFirstRender
      && BROWSER_GLOBALS.has(node.text)
      && !declared.has(node.text)
      && !isInTypePosition(node)
      && isGlobalReference(node)
    ) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      reads.push({ name: node.text, line: line + lineOffset });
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

/** Both script blocks of an island: a read in the plain `<script>` runs at setup exactly like one in `<script setup>`. */
export function readIslandScripts(source: string, filename: string): SFCScriptBlock[] {
  const { descriptor } = parseSfc(source, { filename });
  return [descriptor.script, descriptor.scriptSetup].filter((block): block is SFCScriptBlock => block !== null);
}

export function describeIslandBrowserGlobalReads(
  islandName: string,
  file: string,
  source: string,
): string | null {
  const reads = readIslandScripts(source, file)
    .flatMap((block) => findIslandBrowserGlobalReads(block.content, block.loc.start.line - 1));
  if (reads.length === 0) return null;
  const places = [...new Map(reads.map((read) => [`${read.name}:${read.line}`, read])).values()]
    .map((read) => `${read.name} (${file}:${read.line})`)
    .join(", ");
  return (
    `[resux] Warning: the island "${islandName}" reads a browser global while it sets up: ${places}. The island is rendered on the server, where `
    + `that global does not exist, so its first render can differ from the browser's and Vue does not repair a class or attribute mismatch in production. `
    + `Read it in onMounted instead, or mark the island client-only: <VueIsland name="${islandName}" client-only>. This check looks at the top level of the script and at computed getters only.`
  );
}
