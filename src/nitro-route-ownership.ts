import ts from "typescript";

/** Nitro scans each scanDir independently. API/routes belong to the Resux dispatcher,
 * which supplies the documented event shape instead of exposing a raw h3 event. */
export function withResuxRouteOwnership(source: string): string {
  const file = ts.createSourceFile("nitro.config.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const assignment = file.statements.find(ts.isExportAssignment);
  if (!assignment) return source;
  let expression = assignment.expression;
  const visited = new Set<string>();
  const bindings = new Map<string, ts.Expression>();
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) bindings.set(declaration.name.text, declaration.initializer);
    }
  }
  while (ts.isIdentifier(expression) || ts.isCallExpression(expression) || ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
    if (ts.isIdentifier(expression)) {
      if (visited.has(expression.text)) return source;
      visited.add(expression.text);
      const value = bindings.get(expression.text);
      if (!value) return source;
      expression = value;
    } else if (ts.isCallExpression(expression)) {
      // A computed object with a trailing spread is wrapped once, not rewritten on each prepare.
      if (expression.expression.getText(file).includes('ignore: [...ignore, "api/**", "routes/**"]')) return source;
      if (!expression.arguments.length) return source;
      expression = expression.arguments[0];
    } else {
      expression = expression.expression;
    }
  }
  if (!ts.isObjectLiteralExpression(expression)) return source;
  const property = [...expression.properties].reverse().find(property =>
    (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === "ignore",
  );
  const patterns = ["api/**", "routes/**"];
  const lastSpread = [...expression.properties].reverse().find(ts.isSpreadAssignment);
  if ((lastSpread && (!property || lastSpread.pos > property.pos)) || (property && ts.isShorthandPropertyAssignment(property))) {
    const original = expression.getText(file);
    const wrapped = `(({ ignore = [], ...config }) => ({ ...config, ignore: [...ignore, "api/**", "routes/**"] }))(${original})`;
    return source.slice(0, expression.getStart(file)) + wrapped + source.slice(expression.end);
  }
  if (property && ts.isPropertyAssignment(property)) {
    const value = property.initializer;
    if (ts.isArrayLiteralExpression(value)) {
      const existing = new Set(value.elements.filter(ts.isStringLiteral).map(element => element.text));
      const missing = patterns.filter(pattern => !existing.has(pattern));
      if (!missing.length) return source;
      const separator = value.elements.length && !value.elements.hasTrailingComma ? ", " : " ";
      const position = value.end - 1;
      return source.slice(0, position) + separator + missing.map(pattern => JSON.stringify(pattern)).join(", ") + source.slice(position);
    }
    // Preserve user-computed ignore lists, while appending the required route ownership rules.
    const current = value.getText(file);
    const replacement = `[...(${current}), "api/**", "routes/**"]`;
    return source.slice(0, value.getStart(file)) + replacement + source.slice(value.end);
  }
  const position = expression.getStart(file) + 1;
  return source.slice(0, position) + '\n  ignore: ["api/**", "routes/**"],' + source.slice(position);
}
