import ts from 'typescript';

import { declarationCounts } from './cli-literal-argv';
import { isStringNode, unwrapOperand } from './cli-literal-holder';

const TEST_MODULE = 'node:test';
export const SUITE_NAMES: ReadonlySet<string> = new Set(['describe', 'suite']);
export const TEST_CALLEE = 'test';
export const SKIP_CALLEE = 'skip';
export const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);

export interface TestScope {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
  readonly constants: ReadonlyMap<string, ts.ObjectLiteralExpression>;
  readonly aliases: ReadonlyMap<string, string>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
}
interface NodeTestNames {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
}

export function keyText(expression: ts.Expression): string | undefined {
  const key = unwrapOperand(expression);
  return isStringNode(key) ? key.text : undefined;
}

export function operand(expression: ts.Expression): ts.Expression {
  const value = unwrapOperand(expression);
  return ts.isBinaryExpression(value) &&
    value.operatorToken.kind === ts.SyntaxKind.CommaToken
    ? operand(value.right)
    : value;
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
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isConstDeclaration(node)
    ) {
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

function isConstDeclaration(declaration: ts.VariableDeclaration): boolean {
  return (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
}

function constantInitializers(
  sourceFile: ts.SourceFile,
  counts: ReadonlyMap<string, number>,
): Map<string, ts.Expression[]> {
  const found = new Map<string, ts.Expression[]>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      isConstDeclaration(node) &&
      counts.get(node.name.text) === 1
    )
      found.set(node.name.text, [node.initializer]);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function nodeTestNames(
  sourceFile: ts.SourceFile,
  counts: ReadonlyMap<string, number>,
): NodeTestNames {
  const tests = new Set<string>();
  const suites = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== TEST_MODULE
    )
      continue;
    const clause = statement.importClause;
    if (clause?.name !== undefined) tests.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings))
      namespaces.add(bindings.name.text);
    if (bindings !== undefined && ts.isNamedImports(bindings))
      for (const element of bindings.elements) {
        const imported = (element.propertyName ?? element.name).text;
        if (imported === TEST_CALLEE) tests.add(element.name.text);
        if (SUITE_NAMES.has(imported)) suites.add(element.name.text);
      }
  }
  const once = (names: ReadonlySet<string>): ReadonlySet<string> =>
    new Set([...names].filter((name) => counts.get(name) === 1));
  return {
    tests: once(tests),
    suites: once(suites),
    namespaces: once(namespaces),
  };
}

export function scopeOf(sourceFile: ts.SourceFile): TestScope {
  const counts = declarationCounts(sourceFile);
  const names = nodeTestNames(sourceFile, counts);
  return {
    tests: names.tests,
    suites: names.suites,
    namespaces: names.namespaces,
    constants: objectConstants(sourceFile, counts),
    aliases: testAliases(sourceFile, names.tests, counts),
    initializers: constantInitializers(sourceFile, counts),
  };
}

export function calleeKind(name: string, scope: TestScope): string | undefined {
  const alias = scope.aliases.get(name);
  if (alias !== undefined) return alias;
  if (scope.tests.has(name)) return TEST_CALLEE;
  if (name === TEST_CALLEE || SKIP_NAMES.has(name)) return SKIP_CALLEE;
  return undefined;
}
