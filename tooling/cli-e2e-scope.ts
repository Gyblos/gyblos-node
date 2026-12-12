import ts from 'typescript';

import { bindingNames, declarationCounts } from './cli-literal-argv';
import {
  keyText,
  operand,
  propertyKeyText,
  unwrapOperand,
} from './cli-literal-holder';

const TEST_MODULE = 'node:test';
export const SUITE_NAMES: ReadonlySet<string> = new Set(['describe', 'suite']);
export const CALLEE_KIND = { TEST: 'test', SKIP: 'skip' } as const;
export type CalleeKind = (typeof CALLEE_KIND)[keyof typeof CALLEE_KIND];
export const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);

export interface TestScope {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
  readonly constants: ReadonlyMap<string, ts.ObjectLiteralExpression>;
  readonly aliases: ReadonlyMap<string, CalleeKind>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
  readonly mutable: ReadonlySet<string>;
}
interface NodeTestNames {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
}

export function isSkipMember(expression: ts.Expression): boolean {
  const value = operand(expression);
  if (ts.isPropertyAccessExpression(value))
    return SKIP_NAMES.has(value.name.text);
  if (!ts.isElementAccessExpression(value)) return false;
  const key = keyText(value.argumentExpression);
  return key !== undefined && SKIP_NAMES.has(key);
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
): CalleeKind | undefined {
  const value = operand(expression);
  if (ts.isIdentifier(value)) {
    if (tests.has(value.text)) return CALLEE_KIND.TEST;
    if (value.text === CALLEE_KIND.TEST || SKIP_NAMES.has(value.text))
      return CALLEE_KIND.SKIP;
    return undefined;
  }
  return isSkipMember(value) ? CALLEE_KIND.SKIP : undefined;
}

function isTestIdentifier(
  expression: ts.Expression,
  tests: ReadonlySet<string>,
): boolean {
  const value = unwrapOperand(expression);
  return ts.isIdentifier(value) && tests.has(value.text);
}

function bindingKey(element: ts.BindingElement): string | undefined {
  if (element.propertyName !== undefined)
    return propertyKeyText(element.propertyName);
  return ts.isIdentifier(element.name) ? element.name.text : undefined;
}

function testAliases(
  sourceFile: ts.SourceFile,
  tests: ReadonlySet<string>,
  counts: ReadonlyMap<string, number>,
): Map<string, CalleeKind> {
  const aliases = new Map<string, CalleeKind>();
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
          const keyName = bindingKey(element);
          if (
            keyName !== undefined &&
            SKIP_NAMES.has(keyName) &&
            ts.isIdentifier(element.name) &&
            counts.get(element.name.text) === 1
          )
            aliases.set(element.name.text, CALLEE_KIND.SKIP);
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

function isMutableDeclaration(declaration: ts.VariableDeclaration): boolean {
  if (!isConstDeclaration(declaration)) return true;
  const { initializer } = declaration;
  return (
    initializer !== undefined && ts.isCallExpression(unwrapOperand(initializer))
  );
}

function mutableNames(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && isMutableDeclaration(node))
      for (const name of bindingNames(node.name)) found.add(name);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    )
      found.add(node.left.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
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
        if (imported === CALLEE_KIND.TEST) tests.add(element.name.text);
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
    mutable: mutableNames(sourceFile),
  };
}

export function calleeKind(
  name: string,
  scope: TestScope,
): CalleeKind | undefined {
  const alias = scope.aliases.get(name);
  if (alias !== undefined) return alias;
  if (scope.tests.has(name)) return CALLEE_KIND.TEST;
  if (name === CALLEE_KIND.TEST || SKIP_NAMES.has(name))
    return CALLEE_KIND.SKIP;
  return undefined;
}
