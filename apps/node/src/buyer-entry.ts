import { BUYER_COMMANDS, BUYER_HELP_FLAGS } from '@gyblos/buyer/constants';

type BuyerCommand = (typeof BUYER_COMMANDS)[keyof typeof BUYER_COMMANDS];
type BuyerRoute = (args: readonly string[]) => Promise<unknown>;
export type BuyerRoutes = Readonly<Record<BuyerCommand, BuyerRoute>>;

interface Output {
  write(text: string): unknown;
}

const USAGE = `Usage: gyblos buyer <command> [options]
       gyblos buyer ${BUYER_COMMANDS.START}      (the buyer endpoint: free or paid, chosen from each signed quote)
       gyblos buyer ${BUYER_COMMANDS.FREE}       (the buyer endpoint for free quotes only)
       gyblos buyer ${BUYER_COMMANDS.CHAT}       (a terminal chat over the buyer)
       gyblos buyer ${BUYER_COMMANDS.INIT} [--advanced] [--network devnet|mainnet] [--help]
       gyblos buyer ${BUYER_COMMANDS.SETUP}      (prepares the pinned tokenizer)
       gyblos buyer ${BUYER_COMMANDS.AUTO} <max input USDC/Mtok> <max output USDC/Mtok> | off
       gyblos buyer ${BUYER_COMMANDS.BUDGET} <total USDC> | off
       gyblos buyer ${BUYER_COMMANDS.EXISTING_CHANNEL} on | off
       gyblos buyer ${BUYER_COMMANDS.AGENT} <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>]
       gyblos buyer ${BUYER_COMMANDS.WITHDRAW} [--yes]   (withdraws from closed payment channels; asks first on mainnet)
       gyblos buyer ${BUYER_COMMANDS.SELLERS} [--model <id>] [--json]   (lists sellers with model, price, free/paid and status)
       gyblos buyer ${BUYER_COMMANDS.CODE} <promo code> | off   (saves a signed promo code for discounted or free quotes)
       gyblos buyer ${BUYER_COMMANDS.PORTAL}    start | status [--json]  (a public edge in front of this buyer)
       gyblos buyer ${BUYER_COMMANDS.TUNNEL}     start | status | stop (a named Cloudflare tunnel)
       gyblos buyer ${BUYER_COMMANDS.KEYS}       create <name> <limit USDC> | list | revoke <id> [--json]

The chat, start and free commands accept [--seller <nodeId>] [--no-auto-channel]; chat also accepts [--json].
`;

export const BUYER_ROUTES: BuyerRoutes = {
  [BUYER_COMMANDS.TUNNEL]: async (args) =>
    (await import('./buyer-tunnel-cli')).main(args),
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
  [BUYER_COMMANDS.SETUP]: async () => (await import('./buyer-setup')).main(),
  [BUYER_COMMANDS.AUTO]: async (args) =>
    (await import('./buyer-auto-cli')).main([...args]),
  [BUYER_COMMANDS.BUDGET]: async (args) =>
    (await import('./buyer-auto-cli')).main([...args], BUYER_COMMANDS.BUDGET),
  [BUYER_COMMANDS.EXISTING_CHANNEL]: async (args) =>
    (await import('./buyer-auto-cli')).main(
      [...args],
      BUYER_COMMANDS.EXISTING_CHANNEL,
    ),
  [BUYER_COMMANDS.AGENT]: async (args) =>
    (await import('./buyer-agent-cli')).main([...args]),
  [BUYER_COMMANDS.WITHDRAW]: async (args) =>
    (await import('./buyer-withdraw-paid')).withdrawCommand([...args]),
  [BUYER_COMMANDS.SELLERS]: async (args) =>
    (await import('./buyer-sellers-cli')).main([...args]),
  [BUYER_COMMANDS.CODE]: async (args) =>
    (await import('./buyer-code-cli')).main([...args]),
  [BUYER_COMMANDS.PORTAL]: async (args) =>
    (await import('./buyer-portal-cli')).main([...args]),
  [BUYER_COMMANDS.KEYS]: async (args) =>
    (await import('./buyer-keys-cli')).main([...args]),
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
  if (command !== undefined && BUYER_HELP_FLAGS.includes(command)) {
    output.out.write(USAGE);
    return undefined;
  }
  const known = Object.values(BUYER_COMMANDS).find((name) => name === command);
  if (!known) {
    output.err.write(USAGE);
    return 1;
  }
  const result = await routes[known](rest);
  return typeof result === 'number' ? result : undefined;
}
