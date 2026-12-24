import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  BUYER_COMMANDS,
  BUYER_KEYS_COMMANDS,
  BUYER_WALLET_COMMANDS,
} from '@gyblos/buyer/command-constants';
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

import { realDirectory } from './cli-directories';
import { runsCommand, usesHelper } from './cli-e2e-calls';
import { MIN_REASON_CHARACTERS } from './cli-reasons';

export const CLI_COMMAND_TABLES = {
  entry: ENTRY_COMMANDS,
  cli: CLI_COMMANDS,
  config: CONFIG_COMMANDS,
  buyer: BUYER_COMMANDS,
  buyerChannels: BUYER_CHANNELS_COMMANDS,
  buyerWallet: BUYER_WALLET_COMMANDS,
  buyerKeys: BUYER_KEYS_COMMANDS,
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
type CliE2eExceptionKind =
  (typeof CLI_E2E_EXCEPTION_KINDS)[keyof typeof CLI_E2E_EXCEPTION_KINDS];

interface CliE2eException {
  readonly kind: CliE2eExceptionKind;
  readonly reason: string;
}

export interface CliE2eCoverage {
  readonly tests: Readonly<Record<string, readonly string[]>>;
  readonly exceptions: Readonly<Record<string, CliE2eException>>;
}

const LAB_DIRECTORY = 'tests/lab';
const SUPPORT_DIRECTORY = 'tests/support';
const LAB_TEST_FILE = /^tests\/lab\/cli-e2e-[^/]+\.test\.ts$/;
const SUPPORT_FILE = /^tests\/support\/cli-e2e-[^/]+\.ts$/;

function isCaseFile(path: string): boolean {
  return LAB_TEST_FILE.test(path) || SUPPORT_FILE.test(path);
}

interface SubcommandGroup {
  readonly words: readonly string[];
  readonly bare: boolean;
}

const DERIVED_TABLES: Readonly<Record<keyof CliCommandTables, true>> = {
  entry: true,
  cli: true,
  config: true,
  buyer: true,
  buyerChannels: true,
  buyerWallet: true,
  buyerKeys: true,
  seller: true,
  service: true,
  promo: true,
  verify: true,
  rpc: true,
};

function isDerived(key: string): key is keyof CliCommandTables {
  return Object.hasOwn(DERIVED_TABLES, key);
}

export function cliCommandPaths(
  tables: CliCommandTables = CLI_COMMAND_TABLES,
): string[] {
  for (const key of Object.keys(tables))
    if (!isDerived(key))
      throw new Error(
        `${key} is listed in the command tables but cliCommandPaths does not derive it; add it to the derivation before it can be checked`,
      );
  const {
    entry,
    cli,
    config,
    buyer,
    buyerChannels,
    buyerWallet,
    buyerKeys,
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
    [
      `${entry.BUYER} ${buyer.WALLET}`,
      { words: Object.values(buyerWallet), bare: false },
    ],
    [
      `${entry.BUYER} ${buyer.KEYS}`,
      { words: Object.values(buyerKeys), bare: false },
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

function calledByLabCase(
  support: string,
  files: ReadonlyMap<string, string>,
): boolean {
  return [...files].some(
    ([path, content]) =>
      LAB_TEST_FILE.test(path) && usesHelper(path, content, support),
  );
}

function extensionWords(
  command: string,
  commands: readonly string[],
): ReadonlySet<string> {
  const prefix = `${command} `;
  return new Set(
    commands
      .filter((other) => other.startsWith(prefix))
      .map((other) => other.slice(prefix.length).split(' ')[0] ?? ''),
  );
}

function testIssues(
  command: string,
  paths: readonly string[],
  files: ReadonlyMap<string, string>,
  extensions: ReadonlySet<string>,
): string[] {
  if (paths.length === 0)
    return [`${command}: covered by an empty list of test files`];
  const words = command.split(' ');
  return paths.flatMap((path) => {
    if (!isCaseFile(path))
      return [
        `${command}: ${path} is not a CLI E2E file (tests/lab/cli-e2e-*.test.ts or tests/support/cli-e2e-*.ts)`,
      ];
    const content = files.get(path);
    if (content === undefined) return [`${command}: ${path} does not exist`];
    if (SUPPORT_FILE.test(path) && !calledByLabCase(path, files))
      return [
        `${command}: ${path} is not called from a CLI E2E lab test that runs, so it runs nothing`,
      ];
    if (runsCommand(path, content, words, extensions)) return [];
    return [
      `${command}: ${path} does not run it: no call passes an argument array that starts with ${words.map((word) => `'${word}'`).join(', ')}`,
    ];
  });
}

function coveredByLabIssues(
  command: string,
  files: ReadonlyMap<string, string>,
  extensions: ReadonlySet<string>,
): string[] {
  const words = command.split(' ');
  return [...files].flatMap(([path, content]) => {
    const runs = LAB_TEST_FILE.test(path)
      ? runsCommand(path, content, words, extensions)
      : SUPPORT_FILE.test(path) &&
        calledByLabCase(path, files) &&
        runsCommand(path, content, words, extensions);
    return runs
      ? [
          `${command}: ${path} covers it in CI; move it to tests and remove its exception`,
        ]
      : [];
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
    else if (covering)
      issues.push(
        ...testIssues(
          command,
          covering,
          files,
          extensionWords(command, unique),
        ),
      );
    else if (exception)
      issues.push(
        ...exceptionIssues(command, exception),
        ...coveredByLabIssues(command, files, extensionWords(command, unique)),
      );
    else
      issues.push(
        `${command}: no CLI E2E test and no reviewed exception; add a tests/lab/cli-e2e-*.test.ts case that runs it and list that file under tests for the command in tooling/cli-e2e-coverage-manifest.ts, or list the command as an exception with a reason there`,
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
  for (const directory of [LAB_DIRECTORY, SUPPORT_DIRECTORY]) {
    const absolute = await realDirectory(root, directory);
    const entries = await readdir(absolute, { withFileTypes: true });
    for (const entry of entries.filter((item) =>
      isCaseFile(`${directory}/${item.name}`),
    )) {
      if (!entry.isFile())
        throw new Error(
          `${directory}/${entry.name} must be a regular file, not a symbolic link or a directory`,
        );
      files.set(
        `${directory}/${entry.name}`,
        await readFile(join(absolute, entry.name), 'utf8'),
      );
    }
  }
  return files;
}
