import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

export const CONTINUE = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  continueBudgetAtomic: '5000000',
  maxChannels: 5,
};
export const ASK = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
  continueBudgetAtomic: null,
  maxChannels: 5,
};
export const STOP = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
  continueBudgetAtomic: null,
  maxChannels: 5,
};
export function singleChannel(): BuyerApiPolicy {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '500',
    depositAtomic: '1000000',
    lifetimeMs: 3600000,
    renewalBudgetAtomic: '5000000',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: '11111111111111111111111111111111',
  };
}
