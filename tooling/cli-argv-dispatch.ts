import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import ts from 'typescript';

export interface CliArgumentTable {
  readonly name: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly reason: string;
}

const MIN_REASON_CHARACTERS = 20;
const APPROVED_HINT =
  'an approved table in tooling/cli-e2e-coverage-manifest.ts';
const SOURCE_DIRECTORY = 'apps/node/src';
const ARGV_ROOTS: ReadonlySet<string> = new Set([
  'args',
  'argv',
  'rest',
  'positionals',
]);
const ARGV_NAMES: ReadonlySet<string> = new Set([
  'command',
  'group',
  'subcommand',
  'action',
  'provider',
]);
const INCLUDES_METHODS: ReadonlySet<string> = new Set(['includes', 'indexOf']);
const EQUALITY_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

function isArgvRoot(node: ts.Expression): boolean {
  const target = unwrap(node);
  if (ts.isIdentifier(target)) return ARGV_ROOTS.has(target.text);
  return (
    ts.isPropertyAccessExpression(target) && ARGV_ROOTS.has(target.name.text)
  );
}

function isArgvPosition(node: ts.Expression): boolean {
  const target = unwrap(node);
  if (ts.isElementAccessExpression(target))
    return isArgvRoot(target.expression);
  if (ts.isIdentifier(target)) return ARGV_NAMES.has(target.text);
  if (!ts.isCallExpression(target)) return false;
  const callee = target.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === 'join' &&
    isArgvRoot(callee.expression)
  );
}

function memberProblem(
  node: ts.Expression,
  sourceFile: ts.SourceFile,
  approved: ReadonlySet<string>,
): string | undefined {
  const target = unwrap(node);
  if (
    ts.isPropertyAccessExpression(target) &&
    ts.isIdentifier(target.expression) &&
    approved.has(target.expression.text)
  )
    return undefined;
  return `${target.getText(sourceFile)} is not a member of ${APPROVED_HINT}`;
}

function operandProblem(
  node: ts.Expression,
  sourceFile: ts.SourceFile,
  approved: ReadonlySet<string>,
  stringNames: ReadonlySet<string>,
): string | undefined {
  const target = unwrap(node);
  if (ts.isStringLiteral(target) || ts.isNoSubstitutionTemplateLiteral(target))
    return `${target.getText(sourceFile)} compares a command-line argument with a literal; use a named constant from ${APPROVED_HINT}`;
  if (ts.isTemplateExpression(target)) {
    const literal = [
      target.head,
      ...target.templateSpans.map((span) => span.literal),
    ].find((part) => part.text.trim() !== '');
    if (literal)
      return `${target.getText(sourceFile)} compares a command-line argument with literal text; build it only from named constants from ${APPROVED_HINT}`;
    return target.templateSpans
      .map((span) => memberProblem(span.expression, sourceFile, approved))
      .find((problem) => problem !== undefined);
  }
  if (target.kind === ts.SyntaxKind.NullKeyword) return undefined;
  if (ts.isIdentifier(target) && target.text === 'undefined') return undefined;
  if (ts.isIdentifier(target) && stringNames.has(target.text))
    return `${target.text} is a string constant declared in this file; use a named constant from ${APPROVED_HINT}`;
  if (ts.isIdentifier(target)) return undefined;
  return memberProblem(target, sourceFile, approved);
}

function stringConstantNames(sourceFile: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.isStringLiteral(node.initializer) ||
        ts.isNoSubstitutionTemplateLiteral(node.initializer))
    )
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

export function argvDispatchIssues(
  sources: ReadonlyMap<string, string>,
  approvedTables: readonly string[],
): string[] {
  const approved: ReadonlySet<string> = new Set(approvedTables);
  return [...sources].flatMap(([path, content]) => {
    const sourceFile = ts.createSourceFile(
      path,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    const issues: string[] = [];
    const stringNames = stringConstantNames(sourceFile);
    const check = (operand: ts.Expression) => {
      const problem = operandProblem(
        operand,
        sourceFile,
        approved,
        stringNames,
      );
      if (problem === undefined) return;
      const { line } = sourceFile.getLineAndCharacterOfPosition(
        operand.getStart(sourceFile),
      );
      issues.push(`${path}:${line + 1}: ${problem}`);
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        EQUALITY_OPERATORS.has(node.operatorToken.kind)
      ) {
        if (isArgvPosition(node.left)) check(node.right);
        else if (isArgvPosition(node.right)) check(node.left);
      } else if (ts.isSwitchStatement(node)) {
        if (isArgvPosition(node.expression))
          for (const clause of node.caseBlock.clauses)
            if (ts.isCaseClause(clause)) check(clause.expression);
      } else if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        INCLUDES_METHODS.has(node.expression.name.text) &&
        isArgvRoot(node.expression.expression) &&
        node.arguments[0] !== undefined
      ) {
        check(node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    return issues;
  });
}

export function argumentTableIssues(
  tables: readonly CliArgumentTable[],
  commandWords: ReadonlySet<string>,
): string[] {
  return tables.flatMap((table) => {
    const reason =
      table.reason.trim().length < MIN_REASON_CHARACTERS
        ? [
            `${table.name}: an argument table needs a reason of at least ${MIN_REASON_CHARACTERS} characters that says why it is not a command`,
          ]
        : [];
    const words = Object.values(table.values).flatMap((value) =>
      typeof value === 'string' && commandWords.has(value)
        ? [
            `${table.name}: '${value}' is a command word; an argument table must not hold one, so a command cannot hide behind it`,
          ]
        : [],
    );
    return [...reason, ...words];
  });
}

export async function cliArgvSources(
  root: string,
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const entries = await readdir(join(root, SOURCE_DIRECTORY), {
    withFileTypes: true,
  });
  for (const entry of entries
    .filter(
      (item) =>
        item.isFile() &&
        item.name.endsWith('.ts') &&
        !item.name.endsWith('.test.ts'),
    )
    .sort((a, b) => a.name.localeCompare(b.name)))
    files.set(
      `${SOURCE_DIRECTORY}/${entry.name}`,
      await readFile(join(root, SOURCE_DIRECTORY, entry.name), 'utf8'),
    );
  return files;
}
