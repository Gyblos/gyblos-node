import { controlAtomic, controlObject } from '../control-validation';

export interface BuyerWalletBalance {
  balanceAtomic: string | null;
  solLamports: string | null;
}

export function parseBuyerWalletBalance(value: unknown): BuyerWalletBalance {
  const { balanceAtomic, solLamports } = controlObject(value, [
    'balanceAtomic',
    'solLamports',
  ]);
  return {
    balanceAtomic: balanceAtomic === null ? null : controlAtomic(balanceAtomic),
    solLamports: solLamports === null ? null : controlAtomic(solLamports),
  };
}
