import { posix } from 'node:path';

import ts from 'typescript';

import {
  calleeKind,
  keyText,
  operand,
  scopeOf,
  SKIP_CALLEE,
  SKIP_NAMES,
  SUITE_NAMES,
  TEST_CALLEE,
  type TestScope,
} from './cli-e2e-scope';
import {
  isStringNode,
  propertyKeyText,
  unwrapOperand,
} from './cli-literal-holder';

const TEST_FILE = /\.test\.ts$/;
const REPORTING_ROOTS: ReadonlySet<string> = new Set([
  'console',
  'assert',
  'expect',
]);

function startsWithWords(
  elements: ts.NodeArray<ts.Expression>,
  words: readonly string[],
  extensions: ReadonlySet<string>,
): boolean {
  const matches = words.every((word, index) => {
    const element = elements[index];
    return (
      element !== undefined && isStringNode(element) && element.text === word
    );
  });
  if (!matches) return false;
  const next = elements[words.length];
  if (next === undefined) return true;
  if (!isStringNode(next)) return extensions.size === 0;
  return !extensions.has(next.text);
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

function isSkipped(
  call: ts.CallExpression,
  scope: TestScope,
  inBody: boolean,
): boolean {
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
  if (isTestCall(call, scope, inBody) || isSuiteCall(call, scope))
    return optionsSkip(call, scope);
  return call.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(skipsOption),
  );
}

function isSuiteCall(call: ts.CallExpression, scope: TestScope): boolean {
  const callee = operand(call.expression);
  if (ts.isPropertyAccessExpression(callee))
    return (
      SUITE_NAMES.has(callee.name.text) &&
      ts.isIdentifier(callee.expression) &&
      scope.namespaces.has(callee.expression.text)
    );
  return ts.isIdentifier(callee) && scope.suites.has(callee.text);
}

function isTestCall(
  call: ts.CallExpression,
  scope: TestScope,
  inBody: boolean,
): boolean {
  const callee = operand(call.expression);
  if (ts.isPropertyAccessExpression(callee))
    return (
      callee.name.text === TEST_CALLEE &&
      ((ts.isIdentifier(callee.expression) &&
        scope.namespaces.has(callee.expression.text)) ||
        inBody)
    );
  return (
    ts.isIdentifier(callee) && calleeKind(callee.text, scope) === TEST_CALLEE
  );
}

function optionsSkip(call: ts.CallExpression, scope: TestScope): boolean {
  return call.arguments.some(
    (argument) => !isTitleOrBody(argument) && !runsOptions(argument, scope),
  );
}

function isTitleOrBody(argument: ts.Expression): boolean {
  const value = unwrapOperand(argument);
  return (
    isStringNode(value) ||
    ts.isTemplateExpression(value) ||
    ts.isArrowFunction(value) ||
    ts.isFunctionExpression(value)
  );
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
  const name = propertyKeyText(property.name);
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
  const visit = (node: ts.Node, inBody: boolean, live: boolean): boolean => {
    let body = inBody;
    let childLive = live;
    if (ts.isCallExpression(node)) {
      if (isSkipped(node, scope, inBody)) return false;
      if (live && (inBody || !needsBody) && matches(node, scope)) return true;
      const testCall = isTestCall(node, scope, inBody);
      body = inBody || testCall;
      childLive =
        live && (!needsBody || inBody || testCall || isSuiteCall(node, scope));
    }
    return (
      ts.forEachChild(node, (child) => visit(child, body, childLive)) === true
    );
  };
  return visit(sourceFile, false, true);
}

function resolvesTo(path: string, specifier: string, module: string): boolean {
  if (!specifier.startsWith('.')) return false;
  return posix.normalize(posix.join(posix.dirname(path), specifier)) === module;
}

export function usesHelper(
  path: string,
  content: string,
  helper: string,
): boolean {
  const helperModule = helper.replace(/\.ts$/, '');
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
      !resolvesTo(path, statement.moduleSpecifier.text, helperModule)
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
