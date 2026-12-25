import { BUYER_COMMANDS } from '@gyblos/buyer/command-constants';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { CLI_FAILURE_CODES } from './cli-constants';
import { jsonFailure, jsonRequested } from './cli-json';
import { BUYER_CHANNELS_COMMANDS, EXIT } from './constants';

type BuyerCommand = (typeof BUYER_COMMANDS)[keyof typeof BUYER_COMMANDS];
type BuyerRoute = (args: readonly string[]) => Promise<unknown>;
export type BuyerRoutes = Readonly<Record<BuyerCommand, BuyerRoute>>;

interface Output {
  write(text: string): unknown;
}

export const USAGE = `Usage: gyblos buyer <command> [options]

Get started:
  gyblos buyer ${BUYER_COMMANDS.QUICKSTART} [--json]   (shows wallet, Solana network, balance, open channels and next steps)

Account:
  gyblos buyer ${BUYER_COMMANDS.LOGIN}    (sign in with GitHub)
  gyblos buyer ${BUYER_COMMANDS.WHOAMI} [--json]
  gyblos buyer ${BUYER_COMMANDS.LOGOUT} [--all] [--json]

Set up and check:
  gyblos buyer ${BUYER_COMMANDS.INIT} [--advanced] [--network mainnet|devnet] [--json] [--help]
  gyblos buyer ${BUYER_COMMANDS.SETUP}      (prepares the pinned tokenizer)
  gyblos buyer ${BUYER_COMMANDS.DOCTOR} [--online] [--json]   (checks the buyer setup; --online also reads the RPC, the balance and the index; never pays)
  gyblos buyer ${BUYER_COMMANDS.UPDATE}     (installs the latest gyblos release, keeping the buyer home, wallet and settings)

Ask models:
  gyblos buyer ${BUYER_COMMANDS.START} [--seller <nodeId> [--prepare]] [--no-auto-channel] [--accept-price-change | --seller <nodeId> --price-tolerance 5 | --auto-price-ceilings]   (the buyer endpoint: free or paid, chosen from each signed quote)
  gyblos buyer ${BUYER_COMMANDS.FREE} [--seller <nodeId>] [--no-auto-channel]   (the buyer endpoint for free quotes only)
  gyblos buyer ${BUYER_COMMANDS.CHAT} [--seller <nodeId>] [--no-auto-channel] [--accept-price-change | --seller <nodeId> --price-tolerance 5 | --auto-price-ceilings] [--json] [--timing]   (a terminal chat over the buyer)
  gyblos buyer ${BUYER_COMMANDS.AGENT} <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>] [--json]
  gyblos buyer ${BUYER_COMMANDS.SELLERS} [--model <id>] [--json]   (lists sellers with model, price, free/paid and status)

Spending:
  gyblos buyer ${BUYER_COMMANDS.MAX} <USDC per answer> [--json]   (the most one paid answer may cost; 0 allows free answers only)
  gyblos buyer ${BUYER_COMMANDS.AUTO} <max input USDC/Mtok> <max output USDC/Mtok> | off [--json]
  gyblos buyer ${BUYER_COMMANDS.WHEN_EXHAUSTED} continue <total USDC> | ask | stop [--json]
  gyblos buyer ${BUYER_COMMANDS.CODE} <promo code> | off [--json]   (saves a signed promo code for discounted or free quotes)
  gyblos buyer ${BUYER_COMMANDS.BALANCE} [--json]   (the buyer wallet's USDC and SOL)
  gyblos buyer ${BUYER_COMMANDS.WALLET} address [--json]   (the buyer wallet's public address and Solana network, for funding)
  gyblos buyer ${BUYER_COMMANDS.KEYS} create|list|revoke [--json]   (manage delegated API keys)

Payment channels:
  gyblos buyer ${BUYER_COMMANDS.CHANNELS} [--json]   (lists payment channels with state, used/deposit, end and what returns to the wallet)
  gyblos buyer ${BUYER_COMMANDS.CHANNELS} ${BUYER_CHANNELS_COMMANDS.CLOSE} <seller id prefix> [--yes] [--json]   (closes one channel now: the seller settles, or the buyer withdraws)
  gyblos buyer ${BUYER_COMMANDS.MAX_CHANNELS} <1-${BATCH_SESSION_DEFAULTS.maxSessions}> [--json]   (most seller channels open at once)
  gyblos buyer ${BUYER_COMMANDS.WITHDRAW} [--yes] [--json]   (withdraws from closed payment channels; asks first on mainnet)

The chat, start and free commands accept [--seller <nodeId>] [--no-auto-channel]; chat also accepts [--json] [--reasoning off|low|medium|high]. start with --seller <nodeId> --prepare opens that seller's paid channel before the first question. chat and start accept [--accept-price-change] for a price a seller raised above its confirmed one. Alternatively, use --price-tolerance 5 with --seller to allow up to 5% above confirmed rates, or --auto-price-ceilings without --seller to authorize Auto within the configured rates.
`;

export const isBuyerUpdate = (command: string | undefined) =>
  command === BUYER_COMMANDS.UPDATE;

export const isBuyerOwnHelp = (command: string | undefined) =>
  command === BUYER_COMMANDS.INIT;

export const BUYER_ROUTES: BuyerRoutes = {
  [BUYER_COMMANDS.LOGIN]: async (args) =>
    (await import('./buyer-profile-cli')).profileCommand(
      BUYER_COMMANDS.LOGIN,
      args,
    ),
  [BUYER_COMMANDS.LOGOUT]: async (args) =>
    (await import('./buyer-profile-cli')).profileCommand(
      BUYER_COMMANDS.LOGOUT,
      args,
    ),
  [BUYER_COMMANDS.WHOAMI]: async (args) =>
    (await import('./buyer-profile-cli')).profileCommand(
      BUYER_COMMANDS.WHOAMI,
      args,
    ),
  [BUYER_COMMANDS.START]: async (args) => {
    const { startBuyer } = await import('@gyblos/buyer/buyer-startup');
    return (await import('./buyer-free-main')).main(startBuyer, [...args]);
  },
  [BUYER_COMMANDS.FREE]: async (args) =>
    (await import('./buyer-free-main')).main(undefined, [...args]),
  [BUYER_COMMANDS.CHAT]: async (args) =>
    (await import('./buyer-chat-cli')).main(undefined, [...args]),
  [BUYER_COMMANDS.INIT]: async (args) =>
    (await import('./buyer-init')).main([...args]),
  [BUYER_COMMANDS.SETUP]: async (args) =>
    (await import('./buyer-setup')).setupCommand(args),
  [BUYER_COMMANDS.AUTO]: async (args) =>
    (await import('./buyer-auto-cli')).main([...args]),
  [BUYER_COMMANDS.WHEN_EXHAUSTED]: async (args) =>
    (await import('./buyer-auto-cli')).main(
      [...args],
      BUYER_COMMANDS.WHEN_EXHAUSTED,
    ),
  [BUYER_COMMANDS.MAX]: async (args) =>
    (await import('./buyer-auto-cli')).main([...args], BUYER_COMMANDS.MAX),
  [BUYER_COMMANDS.BALANCE]: async (args) =>
    (await import('./buyer-balance-cli')).main([...args]),
  [BUYER_COMMANDS.DOCTOR]: async (args) =>
    (await import('./buyer-doctor-cli')).main([...args]),
  [BUYER_COMMANDS.MAX_CHANNELS]: async (args) =>
    (await import('./buyer-auto-cli')).main(
      [...args],
      BUYER_COMMANDS.MAX_CHANNELS,
    ),
  [BUYER_COMMANDS.AGENT]: async (args) =>
    (await import('./buyer-agent-cli')).main([...args]),
  [BUYER_COMMANDS.WITHDRAW]: async (args) =>
    (await import('./buyer-withdraw-paid')).withdrawCommand([...args]),
  [BUYER_COMMANDS.SELLERS]: async (args) =>
    (await import('./buyer-sellers-cli')).main([...args]),
  [BUYER_COMMANDS.CHANNELS]: async (args) =>
    (await import('./buyer-channels-cli')).main([...args]),
  [BUYER_COMMANDS.CODE]: async (args) =>
    (await import('./buyer-code-cli')).main([...args]),
  [BUYER_COMMANDS.UPDATE]: async (args) =>
    (await import('./cli-self-update')).updateCommand('buyer', args, {
      env: process.env,
      cwd: process.cwd(),
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    }),
  [BUYER_COMMANDS.WALLET]: async (args) =>
    (await import('./buyer-wallet-cli')).walletCommand([...args]),
  [BUYER_COMMANDS.KEYS]: async (args) =>
    (await import('./buyer-keys-cli')).keysCommand([...args]),
  [BUYER_COMMANDS.QUICKSTART]: async (args) =>
    (await import('./buyer-quickstart')).quickstartCommand([...args]),
};

export async function run(
  args: readonly string[],
  routes: BuyerRoutes = BUYER_ROUTES,
  output: { out: Output; err: Output } = {
    out: process.stdout,
    err: process.stderr,
  },
): Promise<number | undefined> {
  const [command, ...rest] = args;
  const known = Object.values(BUYER_COMMANDS).find((name) => name === command);
  if (!known && jsonRequested(args))
    return jsonFailure(
      { stdout: (text) => output.out.write(text) },
      CLI_FAILURE_CODES.USAGE,
      'the command line was not understood',
      EXIT.failure,
      { usage: USAGE },
    );
  if (!known) {
    output.err.write(USAGE);
    return 1;
  }
  const result = await routes[known](rest);
  return typeof result === 'number' ? result : undefined;
}
