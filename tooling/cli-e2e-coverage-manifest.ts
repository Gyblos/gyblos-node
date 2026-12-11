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
import type {
  CliArgumentTable,
  CliLiteralSite,
  CliTableOwner,
} from './cli-literal-words';

const { OUT_OF_HARNESS, PENDING } = CLI_E2E_EXCEPTION_KINDS;

export const CLI_TABLE_OWNERS: Readonly<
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

export const CLI_LITERAL_SITES: readonly CliLiteralSite[] = [
  {
    path: 'apps/node/src/constants.ts',
    value: 'close',
    holder: 'BUYER_CHANNEL_CLOSE_DIAGNOSTICS',
    count: 1,
    reason:
      'The operation label of the buyer channel close diagnostics: a log field, not the close command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'seller',
    holder: 'SERVICE',
    count: 1,
    reason:
      'The first word of the seller service argv in SERVICE.start, which copies ENTRY_COMMANDS.SELLER because constants.ts cannot import entry.ts without a cycle.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'seller',
    holder: 'LOG_ROLES',
    count: 1,
    reason:
      'The seller role name in LOG_ROLES: a log filter, not the seller command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'buyer',
    holder: 'LOG_ROLES',
    count: 1,
    reason:
      'The buyer role name in LOG_ROLES: a log filter, not the buyer command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'start',
    holder: 'SERVICE',
    count: 1,
    reason:
      'The second word of the seller service argv in SERVICE.start, copied from ENTRY_COMMANDS.START for the same cycle reason.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'service-run',
    holder: 'SERVICE',
    count: 1,
    reason:
      'The Windows task argument for the supervisor in SERVICE.run, copied from ENTRY_COMMANDS.SERVICE_RUN for the same cycle reason.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'stop',
    holder: 'SERVICE',
    count: 1,
    reason:
      'The named-pipe request word of the Windows supervisor in SERVICE.stopRequest: a protocol word, not a command.',
  },
  {
    path: 'apps/node/src/cli-next.ts',
    value: 'off',
    holder: 'LISTING',
    count: 1,
    reason:
      'The LISTING state shown to the seller while publishing is off: a display value, not the off argument.',
  },
  {
    path: 'apps/node/src/buyer-chat-cli.ts',
    value: 'free',
    holder: 'mode',
    count: 1,
    reason:
      'The mode label in the buyer chat header (Mode: free): a display value, not the buyer free command.',
  },
  {
    path: 'apps/node/src/cli.ts',
    value: '--help',
    count: 1,
    reason:
      'The root help flag, not a command word; packages/buyer owns the buyer help flags, and this executable cannot import them (boundary rule).',
  },
  {
    path: 'apps/node/src/cli.ts',
    value: '-h',
    count: 1,
    reason:
      'The short root help flag, not a command word; packages/buyer owns the buyer help flags, and this executable cannot import them (boundary rule).',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: 'seller',
    count: 1,
    reason:
      'The first word of the argv the updater runs to restart the seller service; entry.ts imports this module, so it cannot import ENTRY_COMMANDS without a cycle.',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: 'install',
    count: 1,
    reason:
      'The npm subcommand that installs the released gyblos package (npm install -g), not the seller service install command.',
  },
];

export function cliWords(): Set<string> {
  const values = CLI_ARGUMENT_TABLES.flatMap((table) =>
    Object.values(table.values).filter(
      (value): value is string => typeof value === 'string',
    ),
  );
  return new Set([
    ...cliCommandPaths().flatMap((path) => path.split(' ')),
    ...values,
  ]);
}

const NATIVE_GATED = (file: string, command: string): string =>
  `Its case in ${file} is skipped unless the native transport can bind on the host (NATIVE_CAPABILITY.transportSkip), and a skipped case proves nothing, so ${command} stays pending until that case runs ungated.`;

const NATIVE_GATED_HELPER = (command: string): string =>
  `Every CLI E2E case that runs ${command} is a lab test skipped unless the native transport can bind on the host (NATIVE_CAPABILITY.transportSkip), and a skipped case proves nothing, so ${command} stays pending until a case runs ungated.`;

const SERVICE_MANAGER =
  'Registers the seller with the operating system service manager (systemd user unit, launchd agent or scheduled task), which the E2E harness does not run; tests/node-service-cli.test.ts, tests/node-service-restart.test.ts and the Windows service tests cover it.';

export const CLI_E2E_COVERAGE: CliE2eCoverage = {
  tests: {},
  exceptions: {
    setup: { kind: PENDING, reason: NATIVE_GATED_HELPER('setup') },
    'buyer init': { kind: PENDING, reason: NATIVE_GATED_HELPER('buyer init') },
    'seller start': {
      kind: PENDING,
      reason: NATIVE_GATED(
        'tests/lab/cli-e2e-lifecycle.test.ts',
        'seller start',
      ),
    },
    'buyer start': {
      kind: PENDING,
      reason: NATIVE_GATED(
        'tests/lab/cli-e2e-lifecycle.test.ts',
        'buyer start',
      ),
    },
    'buyer chat': {
      kind: PENDING,
      reason: NATIVE_GATED('tests/lab/cli-e2e-renewal.test.ts', 'buyer chat'),
    },
    'buyer when-exhausted': {
      kind: PENDING,
      reason: NATIVE_GATED(
        'tests/lab/cli-e2e-pool-exhausted.test.ts',
        'buyer when-exhausted',
      ),
    },
    'buyer withdraw': {
      kind: PENDING,
      reason: NATIVE_GATED(
        'tests/lab/cli-e2e-pool-restart.test.ts',
        'buyer withdraw',
      ),
    },
    'buyer channels close': {
      kind: PENDING,
      reason: NATIVE_GATED(
        'tests/lab/cli-e2e-channel-close.test.ts',
        'buyer channels close',
      ),
    },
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
        'Follow-up: an E2E case that lists payment channels; buyer channels close is covered.',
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
    'buyer agent': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case for the coding-agent setup of opencode, pi, codex or claude; it prints the setup, and with --write it writes the files. No agent binary runs.',
    },
    'buyer code': {
      kind: PENDING,
      reason:
        'Follow-up: an E2E case that saves a promo code and checks that a discounted quote uses it.',
    },
  },
};
