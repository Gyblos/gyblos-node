import { BUYER_INIT_FLAGS, PAID_WITHDRAW_FLAGS } from '@gyblos/buyer/constants';
import {
  ARGUMENT_VALUES,
  HELP_FLAGS,
  SELLER_PROMO_LIMITS,
} from '@gyblos/node-app/constants';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

import type { CliArgumentTable } from './cli-argv-dispatch';
import {
  CLI_E2E_EXCEPTION_KINDS,
  type CliE2eCoverage,
} from './cli-e2e-coverage';

const { OUT_OF_HARNESS, PENDING } = CLI_E2E_EXCEPTION_KINDS;

export const CLI_ARGV_COMMAND_TABLES: readonly string[] = [
  'ENTRY_COMMANDS',
  'CLI_COMMANDS',
  'CONFIG_COMMANDS',
  'BUYER_COMMANDS',
  'BUYER_CHANNELS_COMMANDS',
  'SELLER_COMMANDS',
  'SERVICE_COMMANDS',
  'SELLER_PROMO_COMMANDS',
  'VERIFY_COMMANDS',
  'RPC_COMMANDS',
];

export const CLI_ARGUMENT_TABLES: readonly CliArgumentTable[] = [
  {
    name: 'BUYER_INIT_FLAGS',
    values: BUYER_INIT_FLAGS,
    reason: 'Options of `buyer init`: flags, not command words.',
  },
  {
    name: 'PAID_WITHDRAW_FLAGS',
    values: PAID_WITHDRAW_FLAGS,
    reason: 'Flags of `buyer withdraw`: --yes and --help, not command words.',
  },
  {
    name: 'CHANNEL_WHEN_EXHAUSTED',
    values: CHANNEL_WHEN_EXHAUSTED,
    reason: 'The mode argument of `buyer when-exhausted`, not a command word.',
  },
  {
    name: 'SELLER_PROMO_LIMITS',
    values: SELLER_PROMO_LIMITS,
    reason: 'Limits and the --json flag of `seller promo`, not command words.',
  },
  {
    name: 'HELP_FLAGS',
    values: HELP_FLAGS,
    reason: 'The root help flags, which print the usage text.',
  },
  {
    name: 'ARGUMENT_VALUES',
    values: ARGUMENT_VALUES,
    reason: 'Argument values such as `off` for `buyer auto` and `buyer code`.',
  },
];

const SERVICE_MANAGER =
  'Registers the seller with the operating system service manager (systemd user unit, launchd agent or scheduled task), which the E2E harness does not run; tests/node-service-cli.test.ts, tests/node-service-restart.test.ts and the Windows service tests cover it.';

export const CLI_E2E_COVERAGE: CliE2eCoverage = {
  tests: {
    setup: ['tests/support/cli-e2e-host.ts'],
    'seller start': ['tests/lab/cli-e2e-lifecycle.test.ts'],
    'buyer init': ['tests/support/cli-e2e-host.ts'],
    'buyer start': ['tests/lab/cli-e2e-lifecycle.test.ts'],
    'buyer chat': ['tests/lab/cli-e2e-renewal.test.ts'],
    'buyer when-exhausted': ['tests/lab/cli-e2e-pool-exhausted.test.ts'],
    'buyer withdraw': ['tests/lab/cli-e2e-pool-restart.test.ts'],
    'buyer channels close': ['tests/lab/cli-e2e-channel-close.test.ts'],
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
