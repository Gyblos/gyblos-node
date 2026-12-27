import assert from 'node:assert/strict';

import { DEVNET } from '@gyblos/config/network';
import {
  deriveDesktopModels,
  runAutoModelSelection,
} from '@gyblos/desktop/desktop-model-selection';
import type { BuyerFunding } from '@gyblos/desktop/funding-model';
import {
  CATALOG_STATE,
  emptyCatalog,
  type AnnouncedModel,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { policy as basePolicy } from './desktop-paid-chat';

export const now = 2;
export const free: AnnouncedModel = {
  modelId: 'free-model',
  variant: null,
  quantization: null,
  contextTokens: 2048,
  announcements: 2,
  expiresAt: 3,
  free: true,
  inputAtomicPerMtok: '0',
  outputAtomicPerMtok: '0',
};
export const paid: AnnouncedModel = {
  ...free,
  modelId: 'paid-model',
  offerId: 'paid-offer',
  free: false,
  inputAtomicPerMtok: '10',
  outputAtomicPerMtok: '20',
};
export const expensive: AnnouncedModel = {
  ...paid,
  offerId: 'expensive-offer',
  outputAtomicPerMtok: '21',
};
export const freePolicy: BuyerApiPolicy = {
  ...basePolicy,
  autoRoutes: [free.modelId, paid.modelId, 'absent-model'].map((modelId) => ({
    id: modelId,
    modelId,
    maxTokens: basePolicy.maxTokens,
  })),
};
export const paidPolicy: BuyerApiPolicy = {
  ...freePolicy,
  paidAuto: true,
  autoPrices: { inputAtomicPerMtok: '10', outputAtomicPerMtok: '20' },
  depositAtomic: '1000000',
};
export const empty = emptyCatalog();
export function catalog(...models: AnnouncedModel[]): NetworkCatalog {
  return { ...empty, checkedAt: 1, state: CATALOG_STATE.READY, models };
}
export function offers(...models: AnnouncedModel[]) {
  return deriveDesktopModels(catalog(...models), empty, null, now)
    .networkModels;
}

type AutoInput = Parameters<typeof runAutoModelSelection>[0];
export type AutoResult = Parameters<AutoInput['commit']>[0];

export function attempt(overrides: Partial<AutoInput> = {}) {
  const results: AutoResult[] = [];
  const progress: string[] = [];
  const started: string[] = [];
  const input: AutoInput = {
    name: paid.modelId,
    policy: paidPolicy,
    networkModels: offers(paid),
    startAttempt: () => {
      started.push('started');
      return () => true;
    },
    autoListings: async (_name, listings) => ({
      offers: listings,
      partial: false,
    }),
    balance: async () => assert.fail('unexpected funding read'),
    channels: async () => assert.fail('unexpected channel list'),
    notify: (message) => {
      progress.push(message);
    },
    commit: (result) => {
      results.push(result);
    },
    ...overrides,
  };
  return {
    results,
    progress,
    started,
    run: () => runAutoModelSelection(input),
  };
}

export const unfunded: BuyerFunding = {
  payer: paidPolicy.payer,
  network: DEVNET,
  balanceAtomic: '0',
  channelRemainingAtomic: null,
  faucetAvailable: true,
};
export const shortRenewal = {
  ...unfunded,
  channelRemainingAtomic: '1',
  renewalDepositAtomic: '1000000',
};
