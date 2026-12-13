import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import ts from 'typescript';

import { realDirectory, realFile } from './cli-directories';
import { bindingNames } from './cli-literal-argv';
import { parseIssue, scanLiterals, type LiteralHit } from './cli-literal-scan';
import { MIN_REASON_CHARACTERS } from './cli-reasons';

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
  readonly holder: string;
  readonly count: number;
  readonly reason: string;
}

const SOURCE_DIRECTORY = 'apps/node/src';
const CODE_EXTENSION = /\.(?:[cm]?[jt]sx?)$/i;

function reviewKey(path: string, value: string, holder: string): string {
  return `${path}\u0000${value}\u0000${holder}`;
}

export function nestedValues(value: unknown): unknown[] {
  if (Array.isArray(value))
    return value.flatMap((item: unknown) => nestedValues(item));
  if (typeof value !== 'object' || value === null) return [value];
  return Object.values(value).flatMap((item: unknown) => nestedValues(item));
}

export function literalWordIssues(
  sources: ReadonlyMap<string, string>,
  words: ReadonlySet<string>,
  owners: readonly CliTableOwner[],
  reviewed: readonly CliLiteralSite[],
): string[] {
  const issues: string[] = [];
  const groups = new Map<string, LiteralHit[]>();
  for (const [path, content] of sources) {
    const parse = parseIssue(path, content);
    if (parse !== undefined) {
      issues.push(parse);
      continue;
    }
    for (const hit of scanLiterals(path, content, words, owners)) {
      const key = reviewKey(hit.path, hit.value, hit.holder);
      groups.set(key, [...(groups.get(key) ?? []), hit]);
    }
  }
  const sites = new Map<string, CliLiteralSite>();
  for (const site of reviewed) {
    const key = reviewKey(site.path, site.value, site.holder);
    if (sites.has(key)) {
      issues.push(
        `${site.path}: '${site.value}' is listed more than once; merge the entries into one with the total count`,
      );
      continue;
    }
    sites.set(key, site);
    if (site.reason.trim().length < MIN_REASON_CHARACTERS)
      issues.push(
        `${site.path}: reviewed site for '${site.value}' needs a reason of at least ${MIN_REASON_CHARACTERS} characters that says why it is not a command or argument word`,
      );
    if (!groups.has(key))
      issues.push(
        `${site.path}: reviewed site for '${site.value}' is stale: no occurrence is left; remove it`,
      );
  }
  for (const [key, group] of groups) {
    const first = group[0];
    if (first === undefined) continue;
    const site = sites.get(key);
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
        (statement.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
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
    const words = nestedValues(table.values).flatMap((value) =>
      typeof value === 'string' && commandWords.has(value)
        ? [
            `${table.name}: '${value}' is a command word; an argument table must not hold one, so a command cannot hide behind it`,
          ]
        : [],
    );
    return [...reason, ...words];
  });
}

export interface CliCommandTableExemption extends CliTableOwner {
  readonly reason: string;
}

export function undeclaredCommandTableIssues(
  sources: ReadonlyMap<string, string>,
  derived: readonly CliTableOwner[],
  exempt: readonly CliCommandTableExemption[],
): string[] {
  const known = [...derived, ...exempt];
  const shortReasons = exempt
    .filter((owner) => owner.reason.trim().length < MIN_REASON_CHARACTERS)
    .map(
      (owner) =>
        `${owner.name} in ${owner.file} is an exemption without a reason of at least ${MIN_REASON_CHARACTERS} characters that says why it is not a dispatch table`,
    );
  const ownerNames = new Set(known.map((owner) => owner.name));
  const issues = [...sources].flatMap(([path, content]) => {
    const sourceFile = ts.createSourceFile(
      path,
      content,
      ts.ScriptTarget.Latest,
      true,
    );
    const topLevel = topLevelOwnerNames(
      sourceFile,
      known.filter((owner) => owner.file === path).map((owner) => owner.name),
    );
    const exempt = topLevel.filter(
      (name) => topLevel.indexOf(name) === topLevel.lastIndexOf(name),
    );
    const declared = withoutOneEach(
      boundNames(sourceFile, false).filter((name) =>
        name.endsWith('_COMMANDS'),
      ),
      exempt,
    );
    const imported = boundNames(sourceFile, true).filter(
      (name) => name.endsWith('_COMMANDS') && !ownerNames.has(name),
    );
    return [...declared, ...imported].map(
      (name) =>
        `${name} in ${path} is a command table that the CLI coverage check does not derive; list it in CLI_COMMAND_TABLES, or give it a reviewed exemption with a reason`,
    );
  });
  return [...shortReasons, ...issues];
}

function withoutOneEach(
  names: readonly string[],
  removed: readonly string[],
): string[] {
  const left = [...names];
  for (const name of removed) {
    const index = left.indexOf(name);
    if (index !== -1) left.splice(index, 1);
  }
  return left;
}

function topLevelOwnerNames(
  sourceFile: ts.SourceFile,
  owners: readonly string[],
): string[] {
  return sourceFile.statements.flatMap((statement) => {
    if (
      !ts.isVariableStatement(statement) ||
      (statement.declarationList.flags & ts.NodeFlags.Const) === 0 ||
      !statement.modifiers?.some(
        (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
      )
    )
      return [];
    return statement.declarationList.declarations
      .map((declaration) => identifierText(declaration.name))
      .filter(
        (name): name is string => name !== undefined && owners.includes(name),
      );
  });
}

function boundNames(sourceFile: ts.SourceFile, imports: boolean): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (imports) {
      const imported = importedName(node);
      if (imported !== undefined) names.push(imported);
    } else {
      if (ts.isVariableDeclaration(node) || ts.isParameter(node))
        names.push(...bindingNames(node.name));
      const named = namedDeclaration(node);
      if (named !== undefined) names.push(named);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return names;
}

function namedDeclaration(node: ts.Node): string | undefined {
  if (!(
    ts.isEnumDeclaration(node) ||
    ts.isModuleDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isClassExpression(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isPropertyDeclaration(node)
  ))
    return undefined;
  return identifierText(node.name);
}

function importedName(node: ts.Node): string | undefined {
  if (!(
    ts.isImportSpecifier(node) ||
    ts.isImportClause(node) ||
    ts.isNamespaceImport(node) ||
    ts.isImportEqualsDeclaration(node)
  ))
    return undefined;
  const source = importSource(node);
  return source === undefined || source.startsWith('.')
    ? identifierText(node.name)
    : undefined;
}

function importSource(node: ts.Node): string | undefined {
  let declaration: ts.Node | undefined = node;
  while (
    declaration !== undefined &&
    !ts.isImportDeclaration(declaration) &&
    !ts.isImportEqualsDeclaration(declaration)
  )
    declaration = declaration.parent;
  if (declaration === undefined) return undefined;
  if (ts.isImportDeclaration(declaration))
    return ts.isStringLiteral(declaration.moduleSpecifier)
      ? declaration.moduleSpecifier.text
      : undefined;
  const reference = declaration.moduleReference;
  return ts.isExternalModuleReference(reference) &&
    ts.isStringLiteral(reference.expression)
    ? reference.expression.text
    : undefined;
}

function identifierText(name: ts.Node | undefined): string | undefined {
  return name !== undefined && ts.isIdentifier(name) ? name.text : undefined;
}

export async function cliSourceFiles(
  root: string,
): Promise<Map<string, string>> {
  const directory = await realDirectory(root, SOURCE_DIRECTORY);
  const files = new Map<string, string>();
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = `${SOURCE_DIRECTORY}/${entry.name}`;
    if (entry.isSymbolicLink() || entry.isDirectory())
      throw new Error(
        `${path} is a symbolic link or a directory; the CLI literal check reads only regular files directly in ${SOURCE_DIRECTORY}`,
      );
    if (!entry.isFile()) throw new Error(`${path} is not a regular file`);
    if (entry.name.endsWith('.test.ts')) continue;
    if (entry.name.endsWith('.ts'))
      files.set(path, await readFile(join(directory, entry.name), 'utf8'));
    else if (CODE_EXTENSION.test(entry.name))
      throw new Error(
        `${path} has a code extension other than .ts; TypeScript is the only source language`,
      );
  }
  if (files.size === 0)
    throw new Error(
      `${SOURCE_DIRECTORY} holds no TypeScript source file; the CLI literal check would pass with nothing to scan`,
    );
  return files;
}

export async function cliOwnerSources(
  root: string,
  owners: readonly CliTableOwner[],
): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const owner of owners)
    files.set(
      owner.file,
      await readFile(await realFile(root, owner.file), 'utf8'),
    );
  return files;
}
