import { BUYER_LOGOUT_FLAGS } from '@gyblos/buyer/command-constants';
import {
  ARGUMENT_VALUES,
  SELLER_PROMO_LIMITS,
  SERVICE_COMMANDS,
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

const { OUT_OF_HARNESS } = CLI_E2E_EXCEPTION_KINDS;

const CLI_TABLE_OWNERS: Readonly<
  Record<keyof CliCommandTables, CliTableOwner>
> = {
  entry: { name: 'ENTRY_COMMANDS', file: 'apps/node/src/entry.ts' },
  cli: { name: 'CLI_COMMANDS', file: 'apps/node/src/constants.ts' },
  config: { name: 'CONFIG_COMMANDS', file: 'apps/node/src/constants.ts' },
  buyer: {
    name: 'BUYER_COMMANDS',
    file: 'packages/buyer/src/command-constants.ts',
  },
  buyerChannels: {
    name: 'BUYER_CHANNELS_COMMANDS',
    file: 'apps/node/src/constants.ts',
  },
  buyerWallet: {
    name: 'BUYER_WALLET_COMMANDS',
    file: 'packages/buyer/src/command-constants.ts',
  },
  buyerKeys: {
    name: 'BUYER_KEYS_COMMANDS',
    file: 'packages/buyer/src/command-constants.ts',
  },
  seller: { name: 'SELLER_COMMANDS', file: 'apps/node/src/constants.ts' },
  service: { name: 'SERVICE_COMMANDS', file: 'apps/node/src/constants.ts' },
  promo: { name: 'SELLER_PROMO_COMMANDS', file: 'apps/node/src/constants.ts' },
  verify: { name: 'VERIFY_COMMANDS', file: 'apps/node/src/constants.ts' },
  rpc: { name: 'RPC_COMMANDS', file: 'apps/node/src/constants.ts' },
};

export const CLI_ARGUMENT_TABLES: readonly CliArgumentTable[] = [
  {
    name: 'BUYER_LOGOUT_FLAGS',
    file: 'packages/buyer/src/command-constants.ts',
    values: BUYER_LOGOUT_FLAGS,
    reason: 'The global revocation flag for buyer logout.',
  },
  {
    name: 'CHANNEL_WHEN_EXHAUSTED',
    file: 'packages/node/src/buyer-init-constants.ts',
    values: CHANNEL_WHEN_EXHAUSTED,
    alsoCommands: [SERVICE_COMMANDS.STOP],
    reason:
      'The mode argument of `buyer when-exhausted`; its `stop` is not the `seller service stop` command.',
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

export const CLI_E2E_COVERAGE: CliE2eCoverage = {
  tests: {
    setup: ['tests/support/cli-e2e-host.ts', 'tests/lab/cli-e2e-help.test.ts'],
    tokenizer: ['tests/lab/cli-e2e-channel-prepare.test.ts'],
    'buyer setup': ['tests/lab/cli-e2e-help.test.ts'],
    'seller start': [
      'tests/lab/cli-e2e-lifecycle.test.ts',
      'tests/lab/cli-e2e-seller-records.test.ts',
    ],
    'seller service install': ['tests/support/cli-e2e-first-day.ts'],
    'seller service restart': ['tests/support/cli-e2e-first-day.ts'],
    'seller service start': ['tests/support/cli-e2e-first-day.ts'],
    'seller service stop': ['tests/support/cli-e2e-first-day.ts'],
    'seller service uninstall': ['tests/support/cli-e2e-first-day.ts'],
    'seller status': ['tests/lab/cli-e2e-engine-loading.test.ts'],
    'buyer init': [
      'tests/support/cli-e2e-host.ts',
      'tests/lab/cli-e2e-network-choice.test.ts',
    ],
    'seller init': ['tests/lab/cli-e2e-network-choice.test.ts'],
    'buyer start': ['tests/lab/cli-e2e-lifecycle.test.ts'],
    'buyer chat': [
      'tests/lab/cli-e2e-renewal.test.ts',
      'tests/lab/cli-e2e-chat-journey.test.ts',
      'tests/lab/cli-e2e-chat-funding.test.ts',
      'tests/lab/cli-e2e-chat-prices.test.ts',
      'tests/lab/cli-e2e-chat-shortfall.test.ts',
      'tests/lab/cli-e2e-request-timing.test.ts',
      'tests/lab/cli-e2e-chat-json.test.ts',
    ],
    'buyer when-exhausted': ['tests/lab/cli-e2e-pool-exhausted.test.ts'],
    'buyer login': ['tests/lab/cli-e2e-buyer-profile.test.ts'],
    'buyer logout': ['tests/lab/cli-e2e-buyer-profile.test.ts'],
    'buyer whoami': ['tests/lab/cli-e2e-buyer-profile.test.ts'],
    'buyer max': ['tests/lab/cli-e2e-buyer-max-balance.test.ts'],
    'seller register': ['tests/lab/cli-e2e-seller-register.test.ts'],
    'seller rpc': ['tests/lab/cli-e2e-seller-rpc.test.ts'],
    'seller rpc set': ['tests/lab/cli-e2e-seller-rpc.test.ts'],
    'seller rpc reset': ['tests/lab/cli-e2e-seller-rpc.test.ts'],
    'seller verify github': ['tests/lab/cli-e2e-seller-verify.test.ts'],
    'seller name': ['tests/lab/cli-e2e-seller-name.test.ts'],
    doctor: ['tests/lab/cli-e2e-seller-doctor.test.ts'],
    'config validate': ['tests/lab/cli-e2e-config-validate.test.ts'],
    'buyer code': [
      'tests/lab/cli-e2e-promo-paid.test.ts',
      'tests/lab/cli-e2e-promo-code.test.ts',
      'tests/lab/cli-e2e-buyer-causes.test.ts',
    ],
    'seller promo mint': [
      'tests/lab/cli-e2e-seller-promo.test.ts',
      'tests/lab/cli-e2e-promo-code.test.ts',
    ],
    'seller promo list': [
      'tests/lab/cli-e2e-seller-promo.test.ts',
      'tests/lab/cli-e2e-promo-code.test.ts',
    ],
    'buyer free': ['tests/lab/cli-e2e-buyer-commands.test.ts'],
    'buyer sellers': ['tests/lab/cli-e2e-buyer-commands.test.ts'],
    'buyer auto': ['tests/lab/cli-e2e-buyer-commands.test.ts'],
    'buyer max-channels': ['tests/lab/cli-e2e-buyer-commands.test.ts'],
    logs: [
      'tests/lab/cli-e2e-seller-logs.test.ts',
      'tests/lab/cli-e2e-buyer-commands.test.ts',
    ],
    'buyer balance': ['tests/lab/cli-e2e-buyer-max-balance.test.ts'],
    'buyer doctor': ['tests/lab/cli-e2e-buyer-doctor.test.ts'],
    'buyer withdraw': ['tests/lab/cli-e2e-pool-restart.test.ts'],
    'buyer channels': ['tests/lab/cli-e2e-channel-close.test.ts'],
    'buyer channels close': ['tests/lab/cli-e2e-channel-close.test.ts'],
    'buyer agent': [
      'tests/lab/cli-e2e-agent-setup.test.ts',
      'tests/lab/cli-e2e-catalog-routes.test.ts',
    ],
    'buyer wallet address': [
      'tests/lab/cli-e2e-buyer-wallet-quickstart.test.ts',
    ],
    'buyer quickstart': ['tests/lab/cli-e2e-buyer-wallet-quickstart.test.ts'],
    'buyer keys create': ['tests/lab/cli-e2e-buyer-keys.test.ts'],
    'buyer keys list': ['tests/lab/cli-e2e-buyer-keys.test.ts'],
    'buyer keys revoke': ['tests/lab/cli-e2e-buyer-keys.test.ts'],
  },
  exceptions: {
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
  },
};
