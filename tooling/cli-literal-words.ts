import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import ts from 'typescript';

export interface CliTableOwner {
  readonly name: string;
  readonly file: string;
}

export interface CliArgumentTable extends CliTableOwner {
  readonly values: Readonly<Record<string, unknown>>;
  readonly reason: string;
}

export interface CliLiteralSite {
  readonly path: string;
  readonly value: string;
  readonly count: number;
  readonly reason: string;
}

const MIN_REASON_CHARACTERS = 20;
const SOURCE_DIRECTORY = 'apps/node/src';
const LOOKUP_METHODS: ReadonlySet<string> = new Set([
  'includes',
  'indexOf',
  'lastIndexOf',
  'has',
]);
const EQUALITY_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

interface WordHit {
  readonly path: string;
  readonly line: number;
  readonly value: string;
  readonly message: string;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}

function isStringLiteral(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function keepsValue(node: ts.Node): boolean {
  return (
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isArrayLiteralExpression(node) ||
    ts.isObjectLiteralExpression(node) ||
    ts.isPropertyAssignment(node)
  );
}

function heldBy(literal: ts.Node): string | undefined {
  let current: ts.Node = literal;
  for (;;) {
    const parent: ts.Node | undefined = current.parent;
    if (parent === undefined) return undefined;
    if (ts.isVariableDeclaration(parent)) {
      if (parent.initializer !== current || !ts.isIdentifier(parent.name))
        return undefined;
      return parent.name.text;
    }
    if (keepsValue(parent)) {
      current = parent;
      continue;
    }
    if (
      ts.isNewExpression(parent) &&
      ts.isArrayLiteralExpression(current) &&
      parent.arguments?.some((argument) => argument === current) === true
    ) {
      current = parent;
      continue;
    }
    return undefined;
  }
}

function fileHits(
  path: string,
  content: string,
  words: ReadonlySet<string>,
  owners: readonly CliTableOwner[],
): WordHit[] {
  const sourceFile = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const hits: WordHit[] = [];
  const reported = new Set<number>();
  const report = (literal: ts.Node, value: string, message: string) => {
    const start = literal.getStart(sourceFile);
    if (reported.has(start)) return;
    reported.add(start);
    const { line } = sourceFile.getLineAndCharacterOfPosition(start);
    hits.push({ path, line: line + 1, value, message });
  };
  const compared = (operand: ts.Expression) => {
    const literal = unwrap(operand);
    if (isStringLiteral(literal) && words.has(literal.text))
      report(
        literal,
        literal.text,
        `'${literal.text}' is a command or argument word compared in code; compare the named constant from the table that owns it instead`,
      );
  };
  const declared = (literal: ts.Node & { readonly text: string }) => {
    if (!words.has(literal.text)) return;
    const owner = heldBy(literal);
    if (owner === undefined) return;
    if (owners.some((item) => item.file === path && item.name === owner))
      return;
    report(
      literal,
      literal.text,
      `'${literal.text}' is a command or argument word held in '${owner}' outside the table that owns it; reference the owner table or add a reviewed site`,
    );
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      EQUALITY_OPERATORS.has(node.operatorToken.kind)
    ) {
      compared(node.left);
      compared(node.right);
    } else if (ts.isCaseClause(node)) compared(node.expression);
    else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      LOOKUP_METHODS.has(node.expression.name.text) &&
      node.arguments[0] !== undefined
    )
      compared(node.arguments[0]);
    if (isStringLiteral(node)) declared(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return hits;
}

function reviewKey(path: string, value: string): string {
  return `${path}\u0000${value}`;
}

export function literalWordIssues(
  sources: ReadonlyMap<string, string>,
  words: ReadonlySet<string>,
  owners: readonly CliTableOwner[],
  reviewed: readonly CliLiteralSite[],
): string[] {
  const groups = new Map<string, WordHit[]>();
  for (const [path, content] of sources)
    for (const hit of fileHits(path, content, words, owners)) {
      const key = reviewKey(hit.path, hit.value);
      groups.set(key, [...(groups.get(key) ?? []), hit]);
    }
  const issues: string[] = [];
  for (const site of reviewed) {
    if (site.reason.trim().length < MIN_REASON_CHARACTERS)
      issues.push(
        `${site.path}: reviewed site for '${site.value}' needs a reason of at least ${MIN_REASON_CHARACTERS} characters that says why it is not a command or argument word`,
      );
    if (!groups.has(reviewKey(site.path, site.value)))
      issues.push(
        `${site.path}: reviewed site for '${site.value}' is stale: no occurrence is left; remove it`,
      );
  }
  for (const [key, group] of groups) {
    const site = reviewed.find(
      (item) => reviewKey(item.path, item.value) === key,
    );
    const first = group[0];
    if (first === undefined) continue;
    if (site === undefined || site.reason.trim().length < MIN_REASON_CHARACTERS)
      issues.push(
        ...group.map((hit) => `${hit.path}:${hit.line}: ${hit.message}`),
      );
    else if (site.count !== group.length)
      issues.push(
        `${first.path}: '${first.value}' reviewed ${site.count} time(s), found ${group.length}; review the occurrences again`,
      );
  }
  return issues;
}

export function wordOwnerIssues(
  owners: readonly CliTableOwner[],
  files: ReadonlyMap<string, string>,
): string[] {
  return owners.flatMap((owner) => {
    const content = files.get(owner.file);
    if (content === undefined)
      return [`${owner.name}: ${owner.file} does not exist`];
    const sourceFile = ts.createSourceFile(
      owner.file,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    const exported = sourceFile.statements.some(
      (statement) =>
        ts.isVariableStatement(statement) &&
        statement.modifiers?.some(
          (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
        ) === true &&
        statement.declarationList.declarations.some(
          (declaration) =>
            ts.isIdentifier(declaration.name) &&
            declaration.name.text === owner.name,
        ),
    );
    return exported
      ? []
      : [
          `${owner.name}: ${owner.file} must declare it as an exported constant (export const ${owner.name})`,
        ];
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

export async function cliSourceFiles(
  root: string,
): Promise<Map<string, string>> {
  const directory = join(root, SOURCE_DIRECTORY);
  if (!(await lstat(directory)).isDirectory())
    throw new Error(
      `${SOURCE_DIRECTORY} must be a real directory, not a symbolic link or a file`,
    );
  const files = new Map<string, string>();
  const entries = await readdir(directory, { withFileTypes: true });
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
      await readFile(join(directory, entry.name), 'utf8'),
    );
  return files;
}

export async function cliOwnerSources(
  root: string,
  owners: readonly CliTableOwner[],
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const owner of owners)
    files.set(owner.file, await readFile(join(root, owner.file), 'utf8'));
  return files;
}
