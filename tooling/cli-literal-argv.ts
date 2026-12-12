import ts from 'typescript';

import { LOGICAL_OPERATORS, unwrapOperand } from './cli-literal-holder';

const ARGV_ROOTS: ReadonlySet<string> = new Set([
  'args',
  'argv',
  'rest',
  'positionals',
]);
const DERIVED_ARGV_METHODS: ReadonlySet<string> = new Set([
  'slice',
  'at',
  'shift',
  'pop',
  'filter',
  'toLowerCase',
  'toUpperCase',
  'trim',
  'map',
]);

export function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  const elements: readonly ts.ArrayBindingElement[] = name.elements;
  for (const element of elements)
    if (ts.isBindingElement(element)) names.push(...bindingNames(element.name));
  return names;
}

export function argvSide(
  node: ts.Expression,
  tracked: ReadonlySet<string>,
): boolean {
  const expression = unwrapOperand(node);
  if (ts.isIdentifier(expression))
    return ARGV_ROOTS.has(expression.text) || tracked.has(expression.text);
  if (ts.isPropertyAccessExpression(expression))
    return ARGV_ROOTS.has(expression.name.text);
  if (ts.isElementAccessExpression(expression))
    return argvSide(expression.expression, tracked);
  if (ts.isConditionalExpression(expression))
    return (
      argvSide(expression.whenTrue, tracked) ||
      argvSide(expression.whenFalse, tracked)
    );
  if (
    ts.isBinaryExpression(expression) &&
    LOGICAL_OPERATORS.has(expression.operatorToken.kind)
  )
    return (
      argvSide(expression.left, tracked) || argvSide(expression.right, tracked)
    );
  if (ts.isArrayLiteralExpression(expression))
    return expression.elements.some(
      (element) =>
        ts.isSpreadElement(element) && argvSide(element.expression, tracked),
    );
  if (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression)
  )
    return (
      DERIVED_ARGV_METHODS.has(expression.expression.name.text) &&
      argvSide(expression.expression.expression, tracked)
    );
  return false;
}

function callbackParameters(
  call: ts.CallExpression,
  tracked: Set<string>,
): void {
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    !argvSide(call.expression.expression, tracked)
  )
    return;
  for (const argument of call.arguments) {
    if (!ts.isArrowFunction(argument) && !ts.isFunctionExpression(argument))
      continue;
    const [parameter] = argument.parameters;
    if (parameter !== undefined && ts.isIdentifier(parameter.name))
      tracked.add(parameter.name.text);
  }
}

function collectArgvNames(node: ts.Node, tracked: Set<string>): void {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    argvSide(node.initializer, tracked)
  )
    for (const name of bindingNames(node.name)) tracked.add(name);
  else if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isIdentifier(node.left) &&
    argvSide(node.right, tracked)
  )
    tracked.add(node.left.text);
  else if (
    ts.isForOfStatement(node) &&
    ts.isVariableDeclarationList(node.initializer) &&
    argvSide(node.expression, tracked)
  )
    for (const declaration of node.initializer.declarations)
      for (const name of bindingNames(declaration.name)) tracked.add(name);
  else if (ts.isCallExpression(node)) callbackParameters(node, tracked);
  ts.forEachChild(node, (child) => {
    collectArgvNames(child, tracked);
  });
}

export function argvNames(sourceFile: ts.SourceFile): Set<string> {
  const tracked = new Set<string>();
  let size = -1;
  while (size !== tracked.size) {
    size = tracked.size;
    collectArgvNames(sourceFile, tracked);
  }
  return tracked;
}

export function initializersByName(
  sourceFile: ts.SourceFile,
): Map<string, ts.Expression[]> {
  const found = new Map<string, ts.Expression[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    )
      found.set(node.name.text, [
        ...(found.get(node.name.text) ?? []),
        node.initializer,
      ]);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

export function declarationCounts(
  sourceFile: ts.SourceFile,
): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string): void => {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node))
      for (const name of bindingNames(node.name)) add(name);
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassExpression(node)) &&
      node.name !== undefined
    )
      add(node.name.text);
    if (ts.isImportClause(node) && node.name !== undefined) add(node.name.text);
    if (
      ts.isImportSpecifier(node) ||
      ts.isNamespaceImport(node) ||
      ts.isImportEqualsDeclaration(node)
    )
      add(node.name.text);
    if (
      (ts.isModuleDeclaration(node) || ts.isEnumDeclaration(node)) &&
      ts.isIdentifier(node.name)
    )
      add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return counts;
}
