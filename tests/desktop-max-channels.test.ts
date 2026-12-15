import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import {
  channelCountText,
  parseChannelSettings,
  parseWhenExhaustedSetting,
} from '@gyblos/desktop/channel-settings';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './support/desktop-network';

const SAVED = {
  whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
  continueBudgetAtomic: null,
};

function runtime() {
  const writes: number[] = [];
  let stopped = 0;
  let starts = 0;
  let saved: string | undefined;
  let maxChannels = 5;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const checked = {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '10000',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: '11111111111111111111111111111111',
    depositAtomic: '1000000',
    lifetimeMs: 3600000,
  };
  const client = devnetClient(budget, async () => Response.json(checked));
  const buyer = automaticBuyer(
    {
      start: async () => {
        starts++;
        return {
          url: 'http://127.0.0.1:8090/v1/chat/completions',
          token: 'synthetic-private-token',
        };
      },
      stop: async () => {},
      stopWhenIdle: async () => {
        stopped++;
        return true;
      },
      setWhenExhausted: async () => {},
      readChannelSettings: async () => ({ ...SAVED, maxChannels }),
      setMaxChannels: async (count) => {
        writes.push(count);
        maxChannels = count;
        checked.policyId = '00000000-0000-4000-8000-000000000002';
      },
      close: async () => {},
    },
    client,
    budget,
  );
  return {
    buyer,
    client,
    writes,
    starts: () => starts,
    stopped: () => stopped,
  };
}

void test('Settings saves the most channels open at once through the idle managed buyer, then rereads it', async () => {
  const r = runtime();
  await r.buyer.start();
  assert.equal(r.buyer.channelSettings()?.maxChannels, 5);
  const first = r.client.policy()!.policyId;
  await r.buyer.configureWhenExhausted({ maxChannels: 8 }, first);
  assert.deepEqual(r.writes, [8]);
  assert.equal(r.stopped(), 1);
  assert.equal(r.starts(), 2);
  assert.equal(r.buyer.channelSettings()?.maxChannels, 8);
  await assert.rejects(async () =>
    r.buyer.configureWhenExhausted({ maxChannels: 9 }, first),
  );
  assert.deepEqual(r.writes, [8]);
  await r.buyer.close();
});

void test('the channel setting action accepts only a whole number of channels from 1 to 16', () => {
  assert.deepEqual(parseWhenExhaustedSetting({ maxChannels: 16 }), {
    maxChannels: 16,
  });
  for (const bad of [0, 17, 2.5, '5', null])
    assert.throws(() => parseWhenExhaustedSetting({ maxChannels: bad }));
  assert.throws(() =>
    parseWhenExhaustedSetting({ maxChannels: 5, mode: 'ask' }),
  );
});

void test('the channel settings reply carries the most channels open at once', () => {
  assert.deepEqual(parseChannelSettings({ ...SAVED, maxChannels: 16 }), {
    ...SAVED,
    maxChannels: 16,
  });
  for (const maxChannels of [0, 17, 2.5, '5', undefined])
    assert.equal(parseChannelSettings({ ...SAVED, maxChannels }), undefined);
});

void test('the typed channel count accepts only a whole number from 1 to 16', () => {
  assert.equal(channelCountText('5'), 5);
  assert.equal(channelCountText('16'), 16);
  for (const bad of ['', '0', '17', '1.5', ' 5', '05x', '-1', '1e1'])
    assert.equal(channelCountText(bad), null);
});
