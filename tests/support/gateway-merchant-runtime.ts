import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  MAINNET,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_USDC,
} from '@gyblos/config/network';
import {
  createMerchantBuyer,
  createMerchantSeller,
} from '@gyblos/gateway/merchant-runtime';
import type {
  BuyerSessionBackend,
  SellerSessionBackend,
} from '@gyblos/node/session-backend';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  type BatchBuyerOptions,
  type BatchSellerOptions,
} from '@gyblos/payments-upto/batch-session';

import { sessionRig } from './batch-session';

export interface MerchantChannel {
  buyerOptions: BatchBuyerOptions;
  sellerOptions: BatchSellerOptions;
  terms: BatchBuyerOptions['terms'];
  now: BatchBuyerOptions['now'];
  availableBalance?: BuyerSessionBackend['availableBalance'];
  observeAt: (
    paths: BatchBuyerOptions['paths'],
    id: string,
  ) => ReturnType<BuyerSessionBackend['observe']>;
}

export function managedRig() {
  return sessionRig({
    network: MAINNET,
    mint: MAINNET_USDC,
    treasury: MAINNET_GYBLOS_TREASURY,
    depositAtomic: BATCH_SESSION_DEFAULTS.maxDepositAtomic,
  });
}

export function backends(rig: MerchantChannel) {
  const buyer: BuyerSessionBackend = {
    inspect: () => inspectBatchSession(rig.buyerOptions.paths),
    create: (terms) => createBatchBuyer({ ...rig.buyerOptions, terms }),
    availableBalance:
      rig.availableBalance ?? (async () => rig.terms.depositAtomic),
    observe: (id) => rig.observeAt(rig.buyerOptions.paths, id),
  };
  const seller: SellerSessionBackend = {
    inspect: () => inspectBatchSession(rig.sellerOptions.paths),
    create: (terms) => createBatchSeller({ ...rig.sellerOptions, terms }),
  };
  return { buyer, seller };
}

export async function pair(rig: MerchantChannel) {
  const configs = backends(rig);
  const common = { terms: rig.terms, now: rig.now };
  const buyer = await createMerchantBuyer({
    ...common,
    backend: configs.buyer,
  });
  const seller = await createMerchantSeller({
    ...common,
    backend: configs.seller,
  });
  return {
    buyer,
    seller,
    async dispose() {
      await buyer.dispose();
      await seller.dispose();
    },
  };
}
