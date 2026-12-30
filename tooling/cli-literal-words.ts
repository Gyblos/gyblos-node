import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import ts from 'typescript';

import { realDirectory, realFile } from './cli-directories';
import { bindingNames } from './cli-literal-argv';
import { scanLiterals, type LiteralHit } from './cli-literal-scan';
import { MIN_REASON_CHARACTERS } from './cli-reasons';
import { cliProgram, importedTables } from './cli-symbols';

export interface CliTableOwner {
  readonly name: string;
  readonly file: string;
}

export interface CliArgumentTable extends CliTableOwner {
  readonly values: Readonly<Record<string, unknown>>;
  readonly alsoCommands?: readonly string[];
  readonly reason: string;
}

export interface CliLiteralSite {
  readonly path: string;
  readonly value: string;
  readonly holder: string;
  readonly lines: readonly string[];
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
  program = cliProgram(sources),
): string[] {
  const issues: string[] = [];
  const groups = new Map<string, LiteralHit[]>();
  for (const [path, content] of sources) {
    const parse = program.getSyntacticDiagnostics(
      program.getSourceFile(path),
    )[0];
    if (parse !== undefined) {
      issues.push(
        `${path}: does not parse (${ts.flattenDiagnosticMessageText(parse.messageText, ' ')}); the CLI literal check cannot read it`,
      );
      continue;
    }
    for (const hit of scanLiterals(path, content, words, owners, program)) {
      const key = reviewKey(hit.path, hit.value, hit.holder);
      groups.set(key, [...(groups.get(key) ?? []), hit]);
    }
  }
  const sites = new Map<string, CliLiteralSite>();
  for (const site of reviewed) {
    const key = reviewKey(site.path, site.value, site.holder);
    if (sites.has(key)) {
      issues.push(
        `${site.path}: '${site.value}' is listed more than once; merge the entries into one with all reviewed lines`,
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
    else if (site.lines.length !== group.length)
      issues.push(
        `${first.path}: '${first.value}' reviewed ${site.lines.length} time(s), found ${group.length}; review the occurrences again`,
      );
    else if (
      JSON.stringify([...site.lines].sort()) !==
      JSON.stringify(group.map((hit) => hit.text).sort())
    )
      issues.push(
        `${first.path}:${first.line}: reviewed line for '${first.value}' changed; review the occurrences again`,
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
    const values = nestedValues(table.values);
    const shared = table.alsoCommands ?? [];
    const words = values.flatMap((value) =>
      typeof value === 'string' &&
      commandWords.has(value) &&
      !shared.includes(value)
        ? [
            `${table.name}: '${value}' is a command word; an argument table must not hold one, so a command cannot hide behind it`,
          ]
        : [],
    );
    const stale = shared.flatMap((word) => [
      ...(commandWords.has(word)
        ? []
        : [
            `${table.name}: '${word}' is not a command word; remove it from alsoCommands`,
          ]),
      ...(values.includes(word)
        ? []
        : [
            `${table.name}: '${word}' is not one of its values; remove it from alsoCommands`,
          ]),
    ]);
    return [...reason, ...words, ...stale];
  });
}

export interface CliCommandTableExemption extends CliTableOwner {
  readonly reason: string;
}

export function undeclaredCommandTableIssues(
  sources: ReadonlyMap<string, string>,
  derived: readonly CliTableOwner[],
  exempt: readonly CliCommandTableExemption[],
  program = cliProgram(sources),
): string[] {
  const known = [...derived, ...exempt];
  const shortReasons = exempt
    .filter((owner) => owner.reason.trim().length < MIN_REASON_CHARACTERS)
    .map(
      (owner) =>
        `${owner.name} in ${owner.file} is an exemption without a reason of at least ${MIN_REASON_CHARACTERS} characters that says why it is not a dispatch table`,
    );
  const checker = program.getTypeChecker();
  const issues = [...sources.keys()].flatMap((path) => {
    const sourceFile = program.getSourceFile(path);
    if (!sourceFile) throw new Error(`Missing CLI source: ${path}`);
    const topLevel = topLevelOwnerNames(
      sourceFile,
      known.filter((owner) => owner.file === path).map((owner) => owner.name),
    );
    const exempt = topLevel.filter(
      (name) => topLevel.indexOf(name) === topLevel.lastIndexOf(name),
    );
    const declared = withoutOneEach(
      boundNames(sourceFile).filter((name) => name.endsWith('_COMMANDS')),
      exempt,
    );
    const imported = importedTables(sourceFile, checker, known);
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

function boundNames(sourceFile: ts.SourceFile): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) || ts.isParameter(node))
      names.push(...bindingNames(node.name));
    const named = namedDeclaration(node);
    if (named !== undefined) names.push(named);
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
