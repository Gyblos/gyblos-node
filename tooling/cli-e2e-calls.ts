import ts from 'typescript';

import { declarationCounts, initializersByName } from './cli-literal-argv';
import { unwrapOperand } from './cli-literal-holder';

const TEST_WITH_OPTIONS_ARGUMENTS = 3;
const TEST_MODULE = 'node:test';
const TEST_FILE = /\.test\.ts$/;
const SUITE_NAMES: ReadonlySet<string> = new Set(['describe', 'suite']);
const TEST_CALLEE = 'test';
const SKIP_CALLEE = 'skip';
const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);
const REPORTING_ROOTS: ReadonlySet<string> = new Set([
  'console',
  'assert',
  'expect',
]);

interface TestScope {
  readonly tests: ReadonlySet<string>;
  readonly constants: ReadonlyMap<string, ts.ObjectLiteralExpression>;
  readonly aliases: ReadonlyMap<string, string>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
}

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

function keyText(expression: ts.Expression): string | undefined {
  const key = unwrapOperand(expression);
  return ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)
    ? key.text
    : undefined;
}

function operand(expression: ts.Expression): ts.Expression {
  const value = unwrapOperand(expression);
  return ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.CommaToken
    ? operand(value.right)
    : value;
}

function testNames(
  sourceFile: ts.SourceFile,
  counts: ReadonlyMap<string, number>,
): Set<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== TEST_MODULE
    )
      continue;
    const clause = statement.importClause;
    if (clause?.name !== undefined) names.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings !== undefined && ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        if ((element.propertyName ?? element.name).text === TEST_CALLEE)
          names.add(element.name.text);
  }
  return new Set([...names].filter((name) => counts.get(name) === 1));
}

function objectConstants(
  sourceFile: ts.SourceFile,
  counts: ReadonlyMap<string, number>,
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
      if (counts.get(declaration.name.text) !== 1) continue;
      const value = unwrapOperand(declaration.initializer);
      if (ts.isObjectLiteralExpression(value))
        found.set(declaration.name.text, value);
    }
  }
  return found;
}

function aliasKind(
  expression: ts.Expression,
  tests: ReadonlySet<string>,
): string | undefined {
  const value = operand(expression);
  if (ts.isIdentifier(value)) {
    if (tests.has(value.text)) return TEST_CALLEE;
    if (value.text === TEST_CALLEE || SKIP_NAMES.has(value.text))
      return SKIP_CALLEE;
    return undefined;
  }
  if (ts.isPropertyAccessExpression(value) && SKIP_NAMES.has(value.name.text))
    return SKIP_CALLEE;
  if (
    ts.isElementAccessExpression(value) &&
    SKIP_NAMES.has(keyText(value.argumentExpression) ?? '')
  )
    return SKIP_CALLEE;
  return undefined;
}

function isTestIdentifier(
  expression: ts.Expression,
  tests: ReadonlySet<string>,
): boolean {
  const value = unwrapOperand(expression);
  return ts.isIdentifier(value) && tests.has(value.text);
}

function testAliases(
  sourceFile: ts.SourceFile,
  tests: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
): Map<string, string> {
  const aliases = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      if (ts.isIdentifier(node.name)) {
        const kind = aliasKind(node.initializer, tests);
        if (kind !== undefined && counts.get(node.name.text) === 1)
          aliases.set(node.name.text, kind);
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        isTestIdentifier(node.initializer, tests)
      ) {
        for (const element of node.name.elements) {
          const key = element.propertyName ?? element.name;
          const keyName =
            ts.isIdentifier(key) || ts.isStringLiteral(key)
              ? key.text
              : undefined;
          if (
            keyName !== undefined &&
            SKIP_NAMES.has(keyName) &&
            ts.isIdentifier(element.name) &&
            counts.get(element.name.text) === 1
          )
            aliases.set(element.name.text, SKIP_CALLEE);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return aliases;
}

function scopeOf(sourceFile: ts.SourceFile): TestScope {
  const counts = declarationCounts(sourceFile);
  const tests = testNames(sourceFile, counts);
  return {
    tests,
    constants: objectConstants(sourceFile, counts),
    aliases: testAliases(sourceFile, tests, counts),
    initializers: initializersByName(sourceFile),
  };
}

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

function arrayArguments(
  argument: ts.Expression,
  scope: TestScope,
): ts.ArrayLiteralExpression[] {
  const value = unwrapOperand(argument);
  if (ts.isArrayLiteralExpression(value)) return [value];
  if (!ts.isIdentifier(value)) return [];
  return (scope.initializers.get(value.text) ?? [])
    .map((initializer) => unwrapOperand(initializer))
    .filter((initializer) => ts.isArrayLiteralExpression(initializer));
}

function calleeKind(name: string, scope: TestScope): string | undefined {
  const alias = scope.aliases.get(name);
  if (alias !== undefined) return alias;
  if (scope.tests.has(name)) return TEST_CALLEE;
  if (name === TEST_CALLEE || SKIP_NAMES.has(name)) return SKIP_CALLEE;
  return undefined;
}

function isSkipped(call: ts.CallExpression, scope: TestScope): boolean {
  const callee = operand(call.expression);
  if (ts.isPropertyAccessExpression(callee) && SKIP_NAMES.has(callee.name.text))
    return true;
  if (
    ts.isElementAccessExpression(callee) &&
    SKIP_NAMES.has(keyText(callee.argumentExpression) ?? '')
  )
    return true;
  if (ts.isIdentifier(callee) && calleeKind(callee.text, scope) === SKIP_CALLEE)
    return true;
  if (isTestCall(call, scope) || isSuiteCall(call))
    return optionsSkip(call, scope);
  return call.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(skipsOption),
  );
}

function isSuiteCall(call: ts.CallExpression): boolean {
  const callee = operand(call.expression);
  if (ts.isPropertyAccessExpression(callee))
    return SUITE_NAMES.has(callee.name.text);
  return ts.isIdentifier(callee) && SUITE_NAMES.has(callee.text);
}

function isTestCall(call: ts.CallExpression, scope: TestScope): boolean {
  const callee = operand(call.expression);
  if (ts.isPropertyAccessExpression(callee))
    return callee.name.text === TEST_CALLEE;
  return (
    ts.isIdentifier(callee) && calleeKind(callee.text, scope) === TEST_CALLEE
  );
}

function optionsSkip(call: ts.CallExpression, scope: TestScope): boolean {
  if (call.arguments.length < TEST_WITH_OPTIONS_ARGUMENTS) return false;
  const options = call.arguments[1];
  return options === undefined || !runsOptions(options, scope);
}

function runsOptions(options: ts.Expression, scope: TestScope): boolean {
  const expression = unwrapOperand(options);
  const object = ts.isIdentifier(expression)
    ? scope.constants.get(expression.text)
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
  return runsInBody(
    sourceFile,
    TEST_FILE.test(path),
    (call, scope) =>
      !isReporting(call) &&
      call.arguments.some((argument) =>
        arrayArguments(argument, scope).some((array) =>
          startsWithWords(array.elements, words, extensions),
        ),
      ),
  );
}

type CallMatch = (call: ts.CallExpression, scope: TestScope) => boolean;

function runsInBody(
  sourceFile: ts.SourceFile,
  needsBody: boolean,
  matches: CallMatch,
): boolean {
  const scope = scopeOf(sourceFile);
  const visit = (node: ts.Node, inBody: boolean): boolean => {
    if (ts.isCallExpression(node)) {
      if (isSkipped(node, scope)) return false;
      if ((inBody || !needsBody) && matches(node, scope)) return true;
    }
    const body =
      inBody || (ts.isCallExpression(node) && isTestCall(node, scope));
    return ts.forEachChild(node, (child) => visit(child, body)) === true;
  };
  return visit(sourceFile, false);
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
  return runsInBody(
    sourceFile,
    true,
    (call) =>
      ts.isIdentifier(call.expression) && imported.has(call.expression.text),
  );
}
