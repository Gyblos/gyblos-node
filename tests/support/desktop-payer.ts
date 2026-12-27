import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { payerSync } from '@gyblos/desktop/payer-sync';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { type PayerRebind } from '@gyblos/desktop/x402-model';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './desktop-network';

export const OLD_PAYER = '11111111111111111111111111111111';
export const NEW_PAYER = 'SysvarC1ock11111111111111111111111111111111';

export function policy(
  payer: string,
): import('@gyblos/protocol/buyer-api').BuyerApiPolicy {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '0',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer,
  };
}

export function syncFixture(rebind: (address: string) => Promise<PayerRebind>) {
  const state = {
    payer: OLD_PAYER as string | null,
    active: null as string | null,
    requested: [] as string[],
    delivered: [] as number[][],
    keys: [] as Uint8Array[],
    rebinds: [] as string[],
  };
  let told = 0;
  const sync = payerSync({
    active: async () => state.active,
    key: async (address) => {
      state.requested.push(address);
      const key = new Uint8Array(64).fill(address === OLD_PAYER ? 1 : 2);
      state.keys.push(key);
      return key;
    },
    payer: () => state.payer,
    deliver: (key) => {
      state.delivered.push([...key]);
      return true;
    },
    rebind: async (address) => {
      state.rebinds.push(address);
      return rebind(address);
    },
    bound: () => {
      told++;
    },
  });
  return { state, sync, told: () => told };
}

export function runtime(maxAtomic = '0') {
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const checked = { ...policy(OLD_PAYER), maxAtomic };
  const client = devnetClient(budget, async () => Response.json(checked));
  const events: string[] = [];
  let connections = 0;
  const service = {
    start: async () => {
      events.push('start');
      return {
        url: 'http://127.0.0.1:8090/v1/chat/completions',
        token: 'synthetic-private-token',
      };
    },
    stop: async () => {},
    stopWhenIdle: async () => {
      events.push('stop');
      return true;
    },
    setPayer: async (address: string) => {
      events.push('payer ' + address);
      checked.payer = address;
    },
    connected: () => {
      connections++;
    },
    close: async () => {},
  };
  const buyer = automaticBuyer(service, client, budget);
  return {
    buyer,
    client,
    budget,
    checked,
    events,
    service,
    connections: () => connections,
  };
}
