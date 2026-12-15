import {
  ARGUMENT_VALUES,
  SELLER_PROMO_LIMITS,
} from '@gyblos/node-app/constants';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import {
  CLI_E2E_EXCEPTION_KINDS,
  cliCommandPaths,
  type CliCommandTables,
  type CliE2eCoverage,
} from './cli-e2e-coverage';
import {
  nestedValues,
  type CliArgumentTable,
  type CliCommandTableExemption,
  type CliTableOwner,
} from './cli-literal-words';

const { OUT_OF_HARNESS, PENDING } = CLI_E2E_EXCEPTION_KINDS;

const CLI_TABLE_OWNERS: Readonly<
  Record<keyof CliCommandTables, CliTableOwner>
> = {
  entry: { name: 'ENTRY_COMMANDS', file: 'apps/node/src/entry.ts' },
  cli: { name: 'CLI_COMMANDS', file: 'apps/node/src/constants.ts' },
  config: { name: 'CONFIG_COMMANDS', file: 'apps/node/src/constants.ts' },
  buyer: { name: 'BUYER_COMMANDS', file: 'packages/buyer/src/constants.ts' },
  buyerChannels: {
    name: 'BUYER_CHANNELS_COMMANDS',
    file: 'apps/node/src/constants.ts',
  },
  seller: { name: 'SELLER_COMMANDS', file: 'apps/node/src/constants.ts' },
  service: { name: 'SERVICE_COMMANDS', file: 'apps/node/src/constants.ts' },
  promo: { name: 'SELLER_PROMO_COMMANDS', file: 'apps/node/src/constants.ts' },
  verify: { name: 'VERIFY_COMMANDS', file: 'apps/node/src/constants.ts' },
  rpc: { name: 'RPC_COMMANDS', file: 'apps/node/src/constants.ts' },
};

export const CLI_ARGUMENT_TABLES: readonly CliArgumentTable[] = [
  {
    name: 'CHANNEL_WHEN_EXHAUSTED',
    file: 'packages/node/src/buyer-init-constants.ts',
    values: CHANNEL_WHEN_EXHAUSTED,
    reason: 'The mode argument of `buyer when-exhausted`, not a command word.',
  },
  {
    name: 'SELLER_PROMO_LIMITS',
    file: 'apps/node/src/constants.ts',
    values: SELLER_PROMO_LIMITS,
    reason: 'Limits and the --json flag of `seller promo`, not command words.',
  },
  {
    name: 'ARGUMENT_VALUES',
    file: 'apps/node/src/constants.ts',
    values: ARGUMENT_VALUES,
    reason: 'Argument values such as `off` for `buyer auto` and `buyer code`.',
  },
];

export const CLI_WORD_OWNERS: readonly CliTableOwner[] = [
  ...Object.values(CLI_TABLE_OWNERS),
  ...CLI_ARGUMENT_TABLES.map(({ name, file }) => ({ name, file })),
  { name: 'SELLER_PROMO', file: 'apps/node/src/constants.ts' },
  { name: 'SELLER_STATUS', file: 'apps/node/src/constants.ts' },
  { name: 'SELLER_UPDATE', file: 'apps/node/src/constants.ts' },
];

export const CLI_COMMAND_OWNERS: readonly CliTableOwner[] =
  Object.values(CLI_TABLE_OWNERS);

export const CLI_COMMAND_TABLE_EXEMPTIONS: readonly CliCommandTableExemption[] =
  [
    {
      name: 'CHAT_COMMANDS',
      file: 'packages/buyer/src/constants.ts',
      reason: 'Slash commands inside buyer chat are not CLI dispatch commands.',
    },
    {
      name: 'UPDATE_COMMANDS',
      file: 'apps/node/src/cli-update.ts',
      reason:
        'Maps each role to the update sentence the seller and buyer print; it is display text, not a table the CLI dispatches on.',
    },
  ];

export function commandWordsOf(paths: readonly string[]): Set<string> {
  return new Set(paths.flatMap((path) => path.split(' ')));
}

export function cliWords(
  tables: readonly CliArgumentTable[] = CLI_ARGUMENT_TABLES,
  paths: readonly string[] = cliCommandPaths(),
): Set<string> {
  const values = tables.flatMap((table) =>
    nestedValues(table.values).filter(
      (value): value is string => typeof value === 'string',
    ),
  );
  return new Set([...commandWordsOf(paths), ...values]);
}

const SERVICE_MANAGER =
  'Registers the seller with the operating system service manager (systemd user unit, launchd agent or scheduled task), which the E2E harness does not run; tests/node-service-cli.test.ts, tests/node-service-restart.test.ts and the Windows service tests cover it.';

export const CLI_E2E_COVERAGE: CliE2eCoverage = {
  tests: {
    setup: ['tests/support/cli-e2e-host.ts'],
    'seller start': ['tests/lab/cli-e2e-lifecycle.test.ts'],
    'buyer init': ['tests/support/cli-e2e-host.ts'],
    'buyer start': ['tests/lab/cli-e2e-lifecycle.test.ts'],
    'buyer chat': [
      'tests/lab/cli-e2e-renewal.test.ts',
      'tests/lab/cli-e2e-chat-journey.test.ts',
      'tests/lab/cli-e2e-chat-funding.test.ts',
      'tests/lab/cli-e2e-chat-prices.test.ts',
      'tests/lab/cli-e2e-chat-price-rise.test.ts',
      'tests/lab/cli-e2e-chat-shortfall.test.ts',
    ],
    'buyer when-exhausted': ['tests/lab/cli-e2e-pool-exhausted.test.ts'],
    'buyer withdraw': ['tests/lab/cli-e2e-pool-restart.test.ts'],
    'buyer channels close': ['tests/lab/cli-e2e-channel-close.test.ts'],
    'buyer agent': [
      'tests/lab/cli-e2e-agent-setup.test.ts',
      'tests/lab/cli-e2e-catalog-routes.test.ts',
    ],
  },
  exceptions: {
    'service-run': {
      kind: OUT_OF_HARNESS,
      reason:
        'Internal supervisor that the Windows scheduled task runs, not a command a person types; tests/windows-service.test.ts and tests/windows-task.test.ts cover it on Windows CI.',
    },
    'seller service install': { kind: OUT_OF_HARNESS, reason: SERVICE_MANAGER },
    'seller service uninstall': {
      kind: OUT_OF_HARNESS,
      reason: SERVICE_MANAGER,
    },
    'seller service restart': { kind: OUT_OF_HARNESS, reason: SERVICE_MANAGER },
    'seller update': {
      kind: OUT_OF_HARNESS,
      reason:
        'Downloads and replaces the installed release over the network, which the E2E child forbids; tests/node-self-update.test.ts covers the updater.',
    },
    'buyer update': {
      kind: OUT_OF_HARNESS,
      reason:
        'Shares the release updater with seller update, which downloads over the network; tests/node-self-update.test.ts covers the updater.',
    },
    '--version': {
      kind: OUT_OF_HARNESS,
      reason:
        'Prints the release version; the build job in .github/workflows/ci.yml runs the packaged gyblos --version and compares it with the build version.',
    },
    tokenizer: {
      kind: OUT_OF_HARNESS,
      reason:
        'Downloads the pinned tokenizer over the network, which the E2E child forbids; tests/node-tokenizer.test.ts covers it.',
    },
    'buyer setup': {
      kind: OUT_OF_HARNESS,
      reason:
        'Prepares the pinned tokenizer for the buyer over the network, which the E2E child forbids; tests/buyer-setup.test.ts covers it.',
    },
    'seller init': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that runs seller init and then seller start on the file it writes.',
    },
    'seller status': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that runs seller status; the harness reads the status file directly instead.',
    },
    'seller register': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that registers the seller against the identity registry the harness already fakes.',
    },
    'seller rpc': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that shows the Solana RPC URL the seller uses.',
    },
    'seller rpc set': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that sets the Solana RPC URL the seller uses.',
    },
    'seller rpc reset': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that returns the Solana RPC URL to the public default.',
    },
    'seller verify github': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case with a loopback gist, because the E2E child blocks external fetch.',
    },
    'seller promo mint': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that mints a signed code and a buyer redeems it at quote time.',
    },
    'seller promo list': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that lists the codes a seller has minted.',
    },
    'seller name': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that sets, shows and clears the public seller name.',
    },
    logs: {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that prints the seller and buyer logs after a run.',
    },
    doctor: {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that runs doctor against a running seller; unit coverage is in tests/node-doctor-cli.test.ts.',
    },
    'config validate': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case for config validate; the lifecycle test covers the refusal inside seller start, not this command.',
    },
    'buyer free': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case for the free-only buyer endpoint; the paid cases start the buyer with buyer start.',
    },
    'buyer sellers': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that lists sellers with model, price and status.',
    },
    'buyer channels': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that lists payment channels; the close subcommand has its own coverage.',
    },
    'buyer auto': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that sets and clears the automatic price limits.',
    },
    'buyer max-channels': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that sets how many seller channels open at once.',
    },
    'buyer code': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that saves a promo code and checks that a discounted quote uses it.',
    },
  },
};
