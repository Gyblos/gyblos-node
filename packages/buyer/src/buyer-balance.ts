import { type HomeEnvironment } from '@gyblos/config';
import type { SolanaNetwork } from '@gyblos/config/network';
import { buyerSolBalance, buyerUsdcBalance } from '@gyblos/node/buyer-funding';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { loadRole, roleNetwork } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { BUYER_COMMANDS } from './command-constants';
import { BUYER_BALANCE_CODES, BUYER_SETTINGS_MESSAGES } from './constants';

export type BuyerBalanceCode =
  (typeof BUYER_BALANCE_CODES)[keyof typeof BUYER_BALANCE_CODES];

export class BuyerBalanceError extends Error {
  constructor(
    readonly code: BuyerBalanceCode,
    message: string,
  ) {
    super(message);
  }
}

export interface BuyerBalanceReport {
  command: typeof BUYER_COMMANDS.BALANCE;
  network: SolanaNetwork;
  wallet: string;
  usdcAtomic: string;
  solLamports: string;
}

export interface BuyerBalanceReaders {
  usdc: typeof buyerUsdcBalance;
  sol: typeof buyerSolBalance;
}

const LIVE_READERS: BuyerBalanceReaders = {
  usdc: buyerUsdcBalance,
  sol: buyerSolBalance,
};

export async function buyerBalanceReport(
  environment: HomeEnvironment,
  readers: BuyerBalanceReaders = LIVE_READERS,
): Promise<BuyerBalanceReport> {
  const { exists } = await checkBuyerInit(environment);
  if (!exists)
    throw new BuyerBalanceError(
      BUYER_BALANCE_CODES.MISSING,
      BUYER_SETTINGS_MESSAGES.INIT_REQUIRED,
    );
  const role = await loadRole(P2P_ROLES.BUYER, environment);
  const network = await roleNetwork(P2P_ROLES.BUYER, environment);
  if (role.role !== P2P_ROLES.BUYER || network === undefined)
    throw new BuyerBalanceError(
      BUYER_BALANCE_CODES.MISSING,
      BUYER_SETTINGS_MESSAGES.INIT_REQUIRED,
    );
  const [usdcAtomic, solLamports] = await Promise.all([
    readers.usdc(role.buyer, role.rpcUrl, role.mint),
    readers.sol(role.buyer, role.rpcUrl, role.mint),
  ]);
  if (usdcAtomic === null)
    throw new BuyerBalanceError(
      BUYER_BALANCE_CODES.UNAVAILABLE,
      "Could not read the buyer's USDC balance from the RPC in role.json. Try again later.",
    );
  if (solLamports === null)
    throw new BuyerBalanceError(
      BUYER_BALANCE_CODES.UNAVAILABLE,
      "Could not read the buyer's SOL balance from the RPC in role.json. Try again later.",
    );
  return {
    command: BUYER_COMMANDS.BALANCE,
    network,
    wallet: role.buyer,
    usdcAtomic,
    solLamports,
  };
}
