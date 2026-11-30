import ts from "typescript";

const ROUTE_PATTERNS = ["api/**", "routes/**"];
const WRAPPED_IGNORE = 'ignore: [...ignore, "api/**", "routes/**"]';

function configBindings(file: ts.SourceFile): Map<string, ts.Expression> {
  const bindings = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) bindings.set(declaration.name.text, declaration.initializer);
    }
  }
  return bindings;
}

function configObject(file: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
  const assignment = file.statements.find(statement => ts.isExportAssignment(statement));
  if (!assignment || !ts.isExportAssignment(assignment)) return;
  let expression = assignment.expression;
  const bindings = configBindings(file);
  const visited = new Set<string>();
  while (!ts.isObjectLiteralExpression(expression)) {
    if (ts.isIdentifier(expression)) {
      if (visited.has(expression.text)) return;
      visited.add(expression.text);
      const value = bindings.get(expression.text);
      if (!value) return;
      expression = value;
    } else if (ts.isCallExpression(expression)) {
      if (!expression.arguments.length || expression.expression.getText(file).includes(WRAPPED_IGNORE)) return;
      expression = expression.arguments[0];
    } else if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
      expression = expression.expression;
    } else {
      return;
    }
  }
  return expression;
}

function isIgnoreProperty(property: ts.ObjectLiteralElementLike): boolean {
  return (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
    && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === "ignore";
}

function withArrayRules(source: string, value: ts.ArrayLiteralExpression): string {
  const existing = new Set(value.elements.filter(ts.isStringLiteral).map(element => element.text));
  const missing = ROUTE_PATTERNS.filter(pattern => !existing.has(pattern));
  if (!missing.length) return source;
  const separator = value.elements.length && !value.elements.hasTrailingComma ? ", " : " ";
  const position = value.end - 1;
  return source.slice(0, position) + separator + missing.map(pattern => JSON.stringify(pattern)).join(", ") + source.slice(position);
}

/** Nitro scans each scanDir independently. API/routes belong to the Resux dispatcher,
 * which supplies the documented event shape instead of exposing a raw h3 event. */
export function withResuxRouteOwnership(source: string): string {
  const file = ts.createSourceFile("nitro.config.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const object = configObject(file);
  if (!object) return source;
  const reversed = [...object.properties].reverse();
  const property = reversed.find(property => isIgnoreProperty(property));
  const spread = reversed.find(property => ts.isSpreadAssignment(property));
  if ((spread && (!property || spread.pos > property.pos)) || (property && ts.isShorthandPropertyAssignment(property))) {
    // Preserve the effective ignore list when a spread or shorthand determines its value.
    const wrapped = `(({ ignore = [], ...config }) => ({ ...config, ${WRAPPED_IGNORE} }))(${object.getText(file)})`;
    return source.slice(0, object.getStart(file)) + wrapped + source.slice(object.end);
  }
  if (property && ts.isPropertyAssignment(property)) {
    const value = property.initializer;
    if (ts.isArrayLiteralExpression(value)) return withArrayRules(source, value);
    const replacement = `[...((${value.getText(file)}) ?? []), "api/**", "routes/**"]`;
    return source.slice(0, value.getStart(file)) + replacement + source.slice(value.end);
  }
  const position = object.getStart(file) + 1;
  return source.slice(0, position) + '\n  ignore: ["api/**", "routes/**"],' + source.slice(position);
}
