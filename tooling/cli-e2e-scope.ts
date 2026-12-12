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
type CalleeKind = (typeof CALLEE_KIND)[keyof typeof CALLEE_KIND];
export const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);

export interface TestScope {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
  readonly testAliases: ReadonlySet<string>;
  readonly constants: ReadonlyMap<string, ts.ObjectLiteralExpression>;
  readonly initializers: ReadonlyMap<string, readonly ts.Expression[]>;
  readonly skipBound: ReadonlySet<string>;
}
interface NodeTestNames {
  readonly tests: ReadonlySet<string>;
  readonly suites: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
}
interface Derived {
  readonly names: readonly string[];
  readonly source: ts.Expression;
  readonly aliasable: boolean;
}
interface Flow {
  readonly derived: readonly Derived[];
  readonly reassignable: ReadonlySet<string>;
  readonly parameters: ReadonlySet<string>;
}
interface Valuation {
  readonly valued: ReadonlySet<string>;
  readonly aliases: ReadonlySet<string>;
}

export function isFunctionLike(node: ts.Node): boolean {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isClassStaticBlockDeclaration(node)
  );
}

export function isGeneratorFunction(node: ts.Node): boolean {
  return (
    (ts.isFunctionExpression(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node)) &&
    node.asteriskToken !== undefined
  );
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
    if (clause?.isTypeOnly === true) continue;
    if (clause?.name !== undefined) tests.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings !== undefined && ts.isNamespaceImport(bindings))
      namespaces.add(bindings.name.text);
    if (bindings !== undefined && ts.isNamedImports(bindings))
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue;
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

function flowOf(sourceFile: ts.SourceFile): Flow {
  const derived: Derived[] = [];
  const reassignable = new Set<string>();
  const parameters = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      const names = bindingNames(node.name);
      const constant = isConstDeclaration(node);
      if (!constant) for (const name of names) reassignable.add(name);
      if (node.initializer !== undefined)
        derived.push({
          names,
          source: node.initializer,
          aliasable: constant && ts.isIdentifier(node.name),
        });
    }
    if (ts.isParameter(node)) {
      for (const name of bindingNames(node.name)) parameters.add(name);
      if (node.initializer !== undefined)
        derived.push({
          names: bindingNames(node.name),
          source: node.initializer,
          aliasable: false,
        });
    }
    if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      ts.isVariableDeclarationList(node.initializer)
    )
      for (const declaration of node.initializer.declarations)
        derived.push({
          names: bindingNames(declaration.name),
          source: node.expression,
          aliasable: false,
        });
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    )
      reassignable.add(node.left.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { derived, reassignable, parameters };
}

function reachesValue(
  expression: ts.Expression,
  isValued: (name: string) => boolean,
): boolean {
  let found = false;
  const visit = (node: ts.Node, inFunction: boolean): void => {
    if (found) return;
    if (ts.isCallExpression(node) && !inFunction) found = true;
    else if (ts.isIdentifier(node) && isValued(node.text)) found = true;
    else if (
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      isSkipMember(node)
    )
      found = true;
    else
      ts.forEachChild(node, (child) =>
        visit(child, inFunction || isFunctionLike(node)),
      );
  };
  visit(expression, false);
  return found;
}

function valuation(
  flow: Flow,
  names: NodeTestNames,
  counts: ReadonlyMap<string, number>,
): Valuation {
  const valued = new Set<string>();
  const aliases = new Set<string>();
  const isTestName = (name: string): boolean =>
    names.tests.has(name) || aliases.has(name);
  const isValued = (name: string): boolean =>
    valued.has(name) ||
    flow.reassignable.has(name) ||
    names.tests.has(name) ||
    names.namespaces.has(name) ||
    name === CALLEE_KIND.TEST ||
    SKIP_NAMES.has(name);
  let changed = true;
  while (changed) {
    changed = false;
    for (const { names: bound, source, aliasable } of flow.derived) {
      const target = unwrapOperand(source);
      if (
        aliasable &&
        ts.isIdentifier(target) &&
        isTestName(target.text) &&
        bound.every((name) => counts.get(name) === 1)
      ) {
        const fresh = bound.filter((name) => !aliases.has(name));
        for (const name of fresh) aliases.add(name);
        if (fresh.length > 0) changed = true;
        continue;
      }
      const fresh = bound.filter((name) => !valued.has(name));
      if (fresh.length === 0 || !reachesValue(source, isValued)) continue;
      for (const name of fresh) valued.add(name);
      changed = true;
    }
  }
  return { valued, aliases };
}

export function scopeOf(sourceFile: ts.SourceFile): TestScope {
  const counts = declarationCounts(sourceFile);
  const names = nodeTestNames(sourceFile, counts);
  const flow = flowOf(sourceFile);
  const { valued, aliases } = valuation(flow, names, counts);
  return {
    tests: names.tests,
    suites: names.suites,
    namespaces: names.namespaces,
    testAliases: aliases,
    constants: objectConstants(sourceFile, counts),
    initializers: constantInitializers(sourceFile, counts),
    skipBound: new Set([...valued, ...flow.reassignable, ...flow.parameters]),
  };
}

export function calleeKind(
  name: string,
  scope: TestScope,
): CalleeKind | undefined {
  if (scope.skipBound.has(name)) return CALLEE_KIND.SKIP;
  if (scope.tests.has(name) || scope.testAliases.has(name))
    return CALLEE_KIND.TEST;
  if (name === CALLEE_KIND.TEST || SKIP_NAMES.has(name))
    return CALLEE_KIND.SKIP;
  return undefined;
}
