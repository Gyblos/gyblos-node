import ts from 'typescript';

import { unwrapExpression } from './cli-literal-holder';

const TEST_WITH_OPTIONS_ARGUMENTS = 3;

function startsWithWords(
  elements: ts.NodeArray<ts.Expression>,
  words: readonly string[],
  extensions: ReadonlySet<string>,
): boolean {
  const matches = words.every((word, index) => {
    const element = elements[index];
    return (
      element !== undefined &&
      (ts.isStringLiteral(element) ||
        ts.isNoSubstitutionTemplateLiteral(element)) &&
      element.text === word
    );
  });
  if (!matches) return false;
  const next = elements[words.length];
  if (next === undefined) return true;
  if (!ts.isStringLiteral(next) && !ts.isNoSubstitutionTemplateLiteral(next))
    return extensions.size === 0;
  return !extensions.has(next.text);
}

function objectConstants(
  sourceFile: ts.SourceFile,
): Map<string, ts.ObjectLiteralExpression> {
  const found = new Map<string, ts.ObjectLiteralExpression>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      (statement.declarationList.flags & ts.NodeFlags.Const) === 0
    )
      continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
        continue;
      const value = unwrapExpression(declaration.initializer);
      if (ts.isObjectLiteralExpression(value))
        found.set(declaration.name.text, value);
    }
  }
  return found;
}

export function runsCommand(
  path: string,
  content: string,
  words: readonly string[],
  extensions: ReadonlySet<string>,
): boolean {
  const sourceFile = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const constants = objectConstants(sourceFile);
  const aliases = testAliases(sourceFile);
  const visit = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && isSkipped(node, constants, aliases))
      return false;
    if (
      ts.isCallExpression(node) &&
      !isReporting(node) &&
      node.arguments.some(
        (argument) =>
          ts.isArrayLiteralExpression(argument) &&
          startsWithWords(argument.elements, words, extensions),
      )
    )
      return true;
    return ts.forEachChild(node, visit) === true;
  };
  return visit(sourceFile);
}

const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);
const TEST_CALLEE = 'test';
const SKIP_CALLEE = 'skip';
const REPORTING_ROOTS: ReadonlySet<string> = new Set([
  'console',
  'assert',
  'expect',
]);

function isReporting(call: ts.CallExpression): boolean {
  let root: ts.Expression = call.expression;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isCallExpression(root) ||
    ts.isElementAccessExpression(root)
  )
    root = root.expression;
  return ts.isIdentifier(root) && REPORTING_ROOTS.has(root.text);
}

function aliasKind(expression: ts.Expression): string | undefined {
  const value = unwrapExpression(expression);
  if (ts.isIdentifier(value))
    return value.text === 'test'
      ? TEST_CALLEE
      : SKIP_NAMES.has(value.text)
        ? SKIP_CALLEE
        : undefined;
  if (ts.isPropertyAccessExpression(value) && SKIP_NAMES.has(value.name.text))
    return SKIP_CALLEE;
  return undefined;
}

function testAliases(sourceFile: ts.SourceFile): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const kind = aliasKind(node.initializer);
      if (kind !== undefined) aliases.set(node.name.text, kind);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return aliases;
}

function isSkipped(
  call: ts.CallExpression,
  constants: ReadonlyMap<string, ts.ObjectLiteralExpression>,
  aliases: ReadonlyMap<string, string>,
): boolean {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && SKIP_NAMES.has(callee.name.text))
    return true;
  if (
    ts.isElementAccessExpression(callee) &&
    ts.isStringLiteral(callee.argumentExpression) &&
    SKIP_NAMES.has(callee.argumentExpression.text)
  )
    return true;
  if (ts.isIdentifier(callee) && SKIP_NAMES.has(callee.text)) return true;
  if (ts.isIdentifier(callee) && aliases.get(callee.text) === SKIP_CALLEE)
    return true;
  if (
    ts.isIdentifier(callee) &&
    (callee.text === 'test' || aliases.get(callee.text) === TEST_CALLEE) &&
    call.arguments.length >= TEST_WITH_OPTIONS_ARGUMENTS
  ) {
    const options = call.arguments[1];
    return options === undefined || !runsOptions(options, constants);
  }
  return call.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(skipsOption),
  );
}

function runsOptions(
  options: ts.Expression,
  constants: ReadonlyMap<string, ts.ObjectLiteralExpression>,
): boolean {
  const expression = unwrapExpression(options);
  const object = ts.isIdentifier(expression)
    ? constants.get(expression.text)
    : expression;
  if (object === undefined || !ts.isObjectLiteralExpression(object))
    return false;
  return object.properties.every(
    (property) => isNamedOption(property) && !skipsOption(property),
  );
}

function isNamedOption(property: ts.ObjectLiteralElementLike): boolean {
  if (ts.isShorthandPropertyAssignment(property)) return true;
  return (
    ts.isPropertyAssignment(property) &&
    (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
  );
}

function skipsOption(property: ts.ObjectLiteralElementLike): boolean {
  if (ts.isShorthandPropertyAssignment(property))
    return SKIP_NAMES.has(property.name.text);
  if (!ts.isPropertyAssignment(property)) return false;
  const key = property.name;
  const name =
    ts.isIdentifier(key) || ts.isStringLiteral(key) ? key.text : undefined;
  if (name === undefined || !SKIP_NAMES.has(name)) return false;
  const value = property.initializer;
  return !(
    value.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isIdentifier(value) && value.text === 'undefined')
  );
}

export function usesHelper(
  path: string,
  content: string,
  name: string,
): boolean {
  const sourceFile = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const imported = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const clause = statement.importClause;
    if (
      clause === undefined ||
      clause.isTypeOnly ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.endsWith(`/${name}`)
    )
      continue;
    if (clause.name) imported.add(clause.name.text);
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings))
      imported.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        if (!element.isTypeOnly) imported.add(element.name.text);
  }
  let used = false;
  const visit = (node: ts.Node): void => {
    if (used || ts.isImportDeclaration(node)) return;
    if (
      ts.isIdentifier(node) &&
      imported.has(node.text) &&
      !isMemberName(node)
    ) {
      used = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return used;
}

function isMemberName(identifier: ts.Identifier): boolean {
  return (
    ts.isPropertyAccessExpression(identifier.parent) &&
    identifier.parent.name === identifier
  );
}
