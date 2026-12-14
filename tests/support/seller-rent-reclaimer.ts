import { type KeyPairSigner } from '@solana/kit';
import { SOLANA_DEVNET_CAIP2 } from '@x402/svm';

import {
  createSellerRentReclaimer,
  type SellerRentFailure,
  type SellerRentRecovery,
} from '@gyblos/payments-upto/batch-rent-reclaim';

import { chainDouble } from './seller-rent-double';

const noSleep = async () => {};

export function reclaimer(
  feePayer: KeyPairSigner,
  double: ReturnType<typeof chainDouble>,
  options: {
    record?: (recovery: SellerRentRecovery) => Promise<void>;
    maxTxsPerSweep?: number;
  } = {},
) {
  const recoveries: SellerRentRecovery[] = [];
  const failures: SellerRentFailure[] = [];
  const sweeper = createSellerRentReclaimer({
    rpc: double.rpc,
    facilitator: double.facilitator,
    feePayer,
    network: SOLANA_DEVNET_CAIP2,
    sleep: noSleep,
    record: async (recovery) => {
      recoveries.push(recovery);
      await options.record?.(recovery);
    },
    report: (failure) => failures.push(failure),
    maxTxsPerSweep: options.maxTxsPerSweep,
  });
  return { sweeper, recoveries, failures };
}
