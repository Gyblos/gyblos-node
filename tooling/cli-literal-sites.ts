import { USE } from './cli-literal-holder';
import type { CliLiteralSite } from './cli-literal-words';

export const CLI_LITERAL_SITES: readonly CliLiteralSite[] = [
  {
    path: 'apps/node/src/constants.ts',
    value: 'close',
    holder: 'BUYER_CHANNEL_CLOSE_DIAGNOSTICS',
    lines: ["operation: 'close',"],
    reason:
      'The operation label of the buyer channel close diagnostics: a log field, not the close command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'seller',
    holder: 'SERVICE',
    lines: ["start: ['seller', 'start'],"],
    reason:
      'The first word of the seller service argv in SERVICE.start, which copies ENTRY_COMMANDS.SELLER because constants.ts cannot import entry.ts without a cycle.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'seller',
    holder: 'LOG_ROLES',
    lines: ["SELLER: 'seller',"],
    reason:
      'The seller role name in LOG_ROLES: a log filter, not the seller command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'buyer',
    holder: 'LOG_ROLES',
    lines: ["BUYER: 'buyer',"],
    reason:
      'The buyer role name in LOG_ROLES: a log filter, not the buyer command.',
  },
  {
    path: 'apps/node/src/constants.ts',
    value: 'start',
    holder: 'SERVICE',
    lines: ["start: ['seller', 'start'],"],
    reason:
      'The second word of the seller service argv in SERVICE.start, copied from ENTRY_COMMANDS.START for the same cycle reason.',
  },
  {
    path: 'apps/node/src/cli-next.ts',
    value: 'off',
    holder: 'LISTING',
    lines: ["OFF: 'off',"],
    reason:
      'The LISTING state shown to the seller while publishing is off: a display value, not the off argument.',
  },
  {
    path: 'apps/node/src/buyer-chat-cli.ts',
    value: 'free',
    holder: 'mode',
    lines: [": 'free';"],
    reason:
      'The mode label in the buyer chat header (Mode: free): a display value, not the buyer free command.',
  },
  {
    path: 'apps/node/src/cli.ts',
    value: '--help',
    holder: USE.COMPARISON,
    lines: [
      "if (args.length === 1 && (args[0] === '--help' || args[0] === '-h'))",
    ],
    reason:
      'The root help flag, not a command word; the gyblos root reads its own flag; the buyer help flags are BUYER_HELP_FLAGS in packages/buyer/src/constants.ts.',
  },
  {
    path: 'apps/node/src/cli.ts',
    value: '-h',
    holder: USE.COMPARISON,
    lines: [
      "if (args.length === 1 && (args[0] === '--help' || args[0] === '-h'))",
    ],
    reason:
      'The short root help flag, not a command word; the gyblos root reads its own flag; the buyer help flags are BUYER_HELP_FLAGS in packages/buyer/src/constants.ts.',
  },
  {
    path: 'apps/node/src/cli-json.ts',
    value: '--',
    holder: USE.LOOKUP,
    lines: ["export const SEPARATOR = '--';"],
    reason:
      'The end-of-options separator that stops the --json scan at the first argument after it (a seller name may start with -), not a command word; the parser (node:util) owns its meaning.',
  },
  {
    path: 'apps/node/src/cli-help.ts',
    value: '--help',
    holder: USE.LOOKUP,
    lines: ["const HELP_FLAGS = new Set(['--help', '-h']);"],
    reason:
      'The help flag that asks any command for its usage, kept in a set of flags the help check tests; a flag, not a command word. The buyer help flags in packages/buyer stay the owner for buyer executables, which the root CLI cannot import.',
  },
  {
    path: 'apps/node/src/cli-help.ts',
    value: '-h',
    holder: USE.LOOKUP,
    lines: ["const HELP_FLAGS = new Set(['--help', '-h']);"],
    reason:
      'The short help flag that asks any command for its usage, kept in the same set of flags; a flag, not a command word.',
  },
  {
    path: 'apps/node/src/cli-help.ts',
    value: '--',
    holder: USE.LOOKUP,
    lines: ['const end = args.indexOf(SEPARATOR);'],
    reason:
      'The end-of-options separator, imported from cli-json.ts, that bounds the search for a help flag so a value after -- is never read as help; a separator, not a command word.',
  },
  {
    path: 'apps/node/src/cli-help.ts',
    value: '-',
    holder: USE.LOOKUP,
    lines: ["if (word.startsWith('-')) break;"],
    reason:
      'The prefix that marks a flag in the words before a help flag, which end the command path; a flag, not a command word.',
  },
  {
    path: 'apps/node/src/cli-rpc.ts',
    value: '--help',
    holder: USE.LOOKUP,
    lines: ["const HELP = new Set(['--help', '-h']);"],
    reason:
      'The help flag of the RPC command, kept in a set of flags the RPC help check tests; a flag, not a command word.',
  },
  {
    path: 'apps/node/src/cli-rpc.ts',
    value: '-h',
    holder: USE.LOOKUP,
    lines: ["const HELP = new Set(['--help', '-h']);"],
    reason:
      'The short help flag of the RPC command, kept in the same set of flags; a flag, not a command word.',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: 'seller',
    holder: USE.ARGUMENT,
    lines: ["['seller', 'service', SERVICE_COMMANDS.RESTART],"],
    reason:
      'The first word of the argv the updater passes to another process to restart the seller service: a command path handed to gyblos itself, not a dispatch table.',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: 'service',
    holder: USE.ARGUMENT,
    lines: ["['seller', 'service', SERVICE_COMMANDS.RESTART],"],
    reason:
      'The second word of the same restart argv (seller service restart), passed to another process rather than dispatched here.',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: 'install',
    holder: USE.ARGUMENT,
    lines: ["['install', '-g', `gyblos@${latest}`],"],
    reason:
      'The npm subcommand that installs the released gyblos package (npm install -g), not the seller service install command.',
  },
  {
    path: 'apps/node/src/cli-self-update.ts',
    value: '--json',
    holder: USE.ARGUMENT,
    lines: ["'--json',"],
    reason:
      "npm's own --json flag for npm ls, passed to npm; it is not a gyblos argument value.",
  },
  {
    path: 'apps/node/src/gist-tool.ts',
    value: 'list',
    holder: USE.ARGUMENT,
    lines: ["'list',"],
    reason:
      'The subcommand of the GitHub CLI (gh gist list) that gist-tool runs, not a gyblos command.',
  },
  {
    path: 'apps/node/src/cli-register.ts',
    value: 'code',
    holder: USE.LOOKUP,
    lines: [
      "if ('code' in discovery) return fail(discovery.code, discovery.hint);",
    ],
    reason:
      'A field of the discovery result checked with the in operator, not a command.',
  },
  {
    path: 'apps/node/src/cli-status-discovery.ts',
    value: 'github',
    holder: USE.LOOKUP,
    lines: [
      "'github' in listing && listing.github ? line('github', listing.github) : '',",
    ],
    reason:
      'A field of the status listing checked with the in operator, not a command.',
  },
  {
    path: 'apps/node/src/status-system.ts',
    value: 'apps/node/src/bin.ts',
    holder: USE.LOOKUP,
    lines: ['const at = argv.indexOf(SERVICE.entry);'],
    reason: 'The process scan identifies the daemon by its entry script path.',
  },
  {
    path: 'apps/node/src/init-file.ts',
    value: 'code',
    holder: USE.LOOKUP,
    lines: [
      "if (error instanceof Error && 'code' in error && error.code === 'ENOENT')",
      "error instanceof Error && 'code' in error ? error.code : undefined;",
    ],
    reason:
      'The error code field of an operating-system error, checked with the in operator; a field name, not a command.',
  },
];
