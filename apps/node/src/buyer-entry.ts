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
       gyblos buyer ${BUYER_COMMANDS.AUTHORIZE} <grant JSON>   (arms one replacement deposit bound to one question)
       gyblos buyer ${BUYER_COMMANDS.AGENT} <opencode|pi|codex|claude> [--write] [--context <tokens>] [--token-env <NAME>]
       gyblos buyer ${BUYER_COMMANDS.WITHDRAW} [--yes]   (withdraws from closed payment channels; asks first on mainnet)
`;

export const BUYER_ROUTES: BuyerRoutes = {
  [BUYER_COMMANDS.START]: async () => {
    const { startBuyer } = await import('@gyblos/buyer/buyer-startup');
    return (await import('./buyer-free-main')).main(startBuyer);
  },
  [BUYER_COMMANDS.FREE]: async () => (await import('./buyer-free-main')).main(),
  [BUYER_COMMANDS.CHAT]: async () => (await import('./buyer-chat-cli')).main(),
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
  [BUYER_COMMANDS.AUTHORIZE]: async (args) =>
    (await import('./buyer-auto-cli')).main(
      [...args],
      BUYER_COMMANDS.AUTHORIZE,
    ),
  [BUYER_COMMANDS.AGENT]: async (args) =>
    (await import('./buyer-agent-cli')).main([...args]),
  [BUYER_COMMANDS.WITHDRAW]: async (args) =>
    (await import('./buyer-withdraw-paid')).withdrawCommand([...args]),
};

export async function run(
  args: readonly string[],
  routes: BuyerRoutes = BUYER_ROUTES,
  output: { out: Output; err: Output } = {
    out: process.stdout,
    err: process.stderr,
  },
): Promise<1 | undefined> {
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
  await routes[known](rest);
  return undefined;
}
