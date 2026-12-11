import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import ts from 'typescript';

import { BUYER_COMMANDS } from '@gyblos/buyer/constants';
import {
  BUYER_CHANNELS_COMMANDS,
  CLI_COMMANDS,
  CONFIG_COMMANDS,
  RPC_COMMANDS,
  SELLER_COMMANDS,
  SELLER_PROMO_COMMANDS,
  SERVICE_COMMANDS,
  VERIFY_COMMANDS,
} from '@gyblos/node-app/constants';
import { ENTRY_COMMANDS } from '@gyblos/node-app/entry';

export const CLI_COMMAND_TABLES = {
  entry: ENTRY_COMMANDS,
  cli: CLI_COMMANDS,
  config: CONFIG_COMMANDS,
  buyer: BUYER_COMMANDS,
  buyerChannels: BUYER_CHANNELS_COMMANDS,
  seller: SELLER_COMMANDS,
  service: SERVICE_COMMANDS,
  promo: SELLER_PROMO_COMMANDS,
  verify: VERIFY_COMMANDS,
  rpc: RPC_COMMANDS,
} as const;
export type CliCommandTables = typeof CLI_COMMAND_TABLES;

export const CLI_E2E_EXCEPTION_KINDS = {
  PENDING: 'pending',
  OUT_OF_HARNESS: 'out-of-harness',
} as const;
export type CliE2eExceptionKind =
  (typeof CLI_E2E_EXCEPTION_KINDS)[keyof typeof CLI_E2E_EXCEPTION_KINDS];

export interface CliE2eException {
  readonly kind: CliE2eExceptionKind;
  readonly reason: string;
}

export interface CliE2eCoverage {
  readonly tests: Readonly<Record<string, readonly string[]>>;
  readonly exceptions: Readonly<Record<string, CliE2eException>>;
}

const MIN_REASON_CHARACTERS = 20;
const LAB_TEST_FILE = /^tests\/lab\/cli-e2e-[^/]+\.test\.ts$/;
const SUPPORT_FILE = /^tests\/support\/cli-e2e-[^/]+\.ts$/;

interface SubcommandGroup {
  readonly words: readonly string[];
  readonly bare: boolean;
}

export function cliCommandPaths(
  tables: CliCommandTables = CLI_COMMAND_TABLES,
): string[] {
  const {
    entry,
    cli,
    config,
    buyer,
    buyerChannels,
    seller,
    service,
    promo,
    verify,
    rpc,
  } = tables;
  const groups = new Map<string, SubcommandGroup>([
    [cli.CONFIG, { words: Object.values(config), bare: false }],
    [
      `${entry.SELLER} ${seller.RPC}`,
      { words: Object.values(rpc), bare: true },
    ],
    [
      `${entry.SELLER} ${seller.SERVICE}`,
      { words: Object.values(service), bare: false },
    ],
    [
      `${entry.SELLER} ${seller.PROMO}`,
      { words: Object.values(promo), bare: false },
    ],
    [
      `${entry.SELLER} ${seller.VERIFY}`,
      { words: Object.values(verify), bare: false },
    ],
    [
      `${entry.BUYER} ${buyer.CHANNELS}`,
      { words: Object.values(buyerChannels), bare: true },
    ],
  ]);
  const under = (prefix: string, words: readonly string[]) =>
    words.flatMap((word) => {
      const path = prefix ? `${prefix} ${word}` : word;
      const group = groups.get(path);
      if (!group) return [path];
      const subcommands = group.words.map((sub) => `${path} ${sub}`);
      return group.bare ? [path, ...subcommands] : subcommands;
    });
  const topLevel = [
    ...Object.values(entry).filter(
      (word) =>
        word !== entry.SELLER && word !== entry.BUYER && word !== entry.START,
    ),
    ...Object.values(cli),
  ];
  return [
    ...under('', topLevel),
    ...under(entry.SELLER, [entry.START, ...Object.values(seller)]),
    ...under(entry.BUYER, Object.values(buyer)),
  ];
}

function runsCommand(
  path: string,
  content: string,
  words: readonly string[],
): boolean {
  const sourceFile = ts.createSourceFile(
    path,
    content,
    ts.ScriptTarget.Latest,
    true,
  );
  const startsWithWords = (elements: ts.NodeArray<ts.Expression>) =>
    words.every((word, index) => {
      const element = elements[index];
      return (
        element !== undefined &&
        (ts.isStringLiteral(element) ||
          ts.isNoSubstitutionTemplateLiteral(element)) &&
        element.text === word
      );
    });
  const visit = (node: ts.Node): boolean => {
    if (ts.isCallExpression(node) && isSkipped(node)) return false;
    if (
      ts.isCallExpression(node) &&
      !isReporting(node) &&
      node.arguments.some(
        (argument) =>
          ts.isArrayLiteralExpression(argument) &&
          startsWithWords(argument.elements),
      )
    )
      return true;
    return ts.forEachChild(node, visit) === true;
  };
  return visit(sourceFile);
}

const SKIP_NAMES: ReadonlySet<string> = new Set(['skip', 'todo']);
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

function isSkipped(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee) && SKIP_NAMES.has(callee.name.text))
    return true;
  return call.arguments.some(
    (argument) =>
      ts.isObjectLiteralExpression(argument) &&
      argument.properties.some(skipsOption),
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

function usesHelper(path: string, content: string, name: string): boolean {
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

function importedByLabTest(
  support: string,
  files: ReadonlyMap<string, string>,
): boolean {
  const name = support.slice(support.lastIndexOf('/') + 1).replace(/\.ts$/, '');
  return [...files].some(
    ([path, content]) =>
      LAB_TEST_FILE.test(path) && usesHelper(path, content, name),
  );
}

function testIssues(
  command: string,
  paths: readonly string[],
  files: ReadonlyMap<string, string>,
): string[] {
  if (paths.length === 0)
    return [`${command}: covered by an empty list of test files`];
  const words = command.split(' ');
  return paths.flatMap((path) => {
    if (!LAB_TEST_FILE.test(path) && !SUPPORT_FILE.test(path))
      return [
        `${command}: ${path} is not a CLI E2E file (tests/lab/cli-e2e-*.test.ts or tests/support/cli-e2e-*.ts)`,
      ];
    const content = files.get(path);
    if (content === undefined) return [`${command}: ${path} does not exist`];
    if (SUPPORT_FILE.test(path) && !importedByLabTest(path, files))
      return [
        `${command}: ${path} is not imported by any CLI E2E lab test, so it runs nothing`,
      ];
    if (runsCommand(path, content, words)) return [];
    return [
      `${command}: ${path} does not run it: no call passes an argument array that starts with ${words.map((word) => `'${word}'`).join(', ')}`,
    ];
  });
}

function exceptionIssues(
  command: string,
  exception: CliE2eException,
): string[] {
  if (exception.reason.trim().length < MIN_REASON_CHARACTERS)
    return [
      `${command}: an exception needs a reason of at least ${MIN_REASON_CHARACTERS} characters that says why no CLI E2E test runs it`,
    ];
  return [];
}

export function cliE2eCoverageIssues(
  commands: readonly string[],
  coverage: CliE2eCoverage,
  files: ReadonlyMap<string, string>,
): string[] {
  const issues: string[] = [];
  const counts = new Map<string, number>();
  for (const command of commands)
    counts.set(command, (counts.get(command) ?? 0) + 1);
  for (const [command, count] of counts)
    if (count > 1)
      issues.push(
        `${command}: derived more than once (duplicate); each command path must be unique`,
      );
  const unique = [...counts.keys()];
  const tests = new Map(Object.entries(coverage.tests));
  const exceptions = new Map(Object.entries(coverage.exceptions));
  for (const command of unique) {
    const covering = tests.get(command);
    const exception = exceptions.get(command);
    if (covering && exception)
      issues.push(
        `${command}: listed both as covered and as an exception; keep one`,
      );
    else if (covering) issues.push(...testIssues(command, covering, files));
    else if (exception) issues.push(...exceptionIssues(command, exception));
    else
      issues.push(
        `${command}: no CLI E2E test and no reviewed exception; add a tests/lab/cli-e2e-*.test.ts case that runs it, or list it with a reason in tooling/cli-e2e-coverage-manifest.ts`,
      );
  }
  const stale = new Set([...tests.keys(), ...exceptions.keys()]);
  for (const command of stale)
    if (!unique.includes(command))
      issues.push(
        `${command}: not a CLI command in the command tables; remove it from tooling/cli-e2e-coverage-manifest.ts`,
      );
  return issues;
}

export async function cliE2eFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const directories: readonly [string, RegExp][] = [
    ['tests/lab', /^cli-e2e-[^/]+\.test\.ts$/],
    ['tests/support', /^cli-e2e-[^/]+\.ts$/],
  ];
  for (const [directory, pattern] of directories) {
    if (!(await lstat(join(root, directory))).isDirectory())
      throw new Error(
        `${directory} must be a real directory, not a symbolic link or a file`,
      );
    const names = (
      await readdir(join(root, directory), { withFileTypes: true })
    )
      .filter((entry) => entry.isFile() && pattern.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    for (const name of names)
      files.set(
        `${directory}/${name}`,
        await readFile(join(root, directory, name), 'utf8'),
      );
  }
  return files;
}
