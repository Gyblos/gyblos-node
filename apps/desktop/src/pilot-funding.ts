import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';

export function pilotFunding(balanceAtomic: string) {
  const cap = BigInt(MAINNET_PILOT_MAX_USDC_ATOMIC);
  const balance = BigInt(balanceAtomic);
  return {
    capAtomic: MAINNET_PILOT_MAX_USDC_ATOMIC,
    missingAtomic: String(balance < cap ? cap - balance : 0n),
    channels: Number(balance / cap),
  };
}
