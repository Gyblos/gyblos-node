import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import { setBuyerWhenExhausted } from '@gyblos/buyer/auto-settings';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { batchSessionPathsIn, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { buyerChannel, buyerChannelPaths } from '../support/buyer-channel';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const LIFETIME_MS = 3600000;
const deadline = () => AbortSignal.timeout(30000);

async function strictChannel(t: TestContext) {
  const request = globalThis.fetch;
  const host = await sessionProductHost();
  t.after(host.close);
  const first = await buyerClient(host, request, '50000');
  const second = await buyerClient(host, request, '50000');
  const opened = await first.ask(64, deadline());
  assert.equal(opened.status, 200, await opened.clone().text());
  await opened.arrayBuffer();
  const stored = await buyerChannel();
  const channelId = stored?.snapshot.channelId;
  assert.ok(channelId);
  await host.stopBuyer();
  await setBuyerWhenExhausted(process.env, {
    mode: CHANNEL_WHEN_EXHAUSTED.STOP,
  });
  const saved = parseBuyerSelectionConfig(
    parseBuyerConfigToml(
      await readFile(
        rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
        'utf8',
      ),
    ),
  );
  assert.equal(saved.session?.whenExhausted, CHANNEL_WHEN_EXHAUSTED.STOP);
  await host.restartBuyer();
  const deposits = () =>
    host.finance.calls.filter((call) => call === 'deposit').length;
  return { host, first, second, channelId, deposits };
}

async function refusedUnsent(response: Response, code: string) {
  const data = await response.json();
  assert.equal(response.status, 400, JSON.stringify(data));
  assert.equal(data.error.code, code);
  assert.equal(data.error[BUYER_API.NEVER_SENT_FIELD], true);
}

void test(
  'an existing-channel-only buyer reuses its channel after restart without another deposit',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
  async (t) => {
    const { host, first, second, deposits } = await strictChannel(t);
    for (const client of [first, second]) {
      const response = await client.ask(64, deadline());
      assert.equal(response.status, 200, await response.clone().text());
      await response.arrayBuffer();
    }
    assert.equal(deposits(), 1);
    assert.equal(host.engine.attempts(), 3);
  },
);

for (const [ending, code] of [
  ['settled', SESSION_CODES.CLOSED],
  ['expired', SESSION_CODES.EXPIRED],
] as const)
  void test(
    `racing clients on an existing-channel-only buyer cannot replace a ${ending} channel across restart`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: 90000 },
    async (t) => {
      const { host, first, second, channelId, deposits } =
        await strictChannel(t);
      if (ending === 'settled')
        host.finance.settled.set(channelId, {
          channelId,
          chargedAtomic: '0',
          refundedAtomic: '100000',
          transaction: 'syntheticIndependentClose',
        });
      else host.advanceChannelClock(LIFETIME_MS);
      const attempts = host.engine.attempts();
      for (const response of await Promise.all([
        first.ask(64, deadline()),
        second.ask(64, deadline()),
      ]))
        await refusedUnsent(response, code);
      await host.restartBuyer();
      await refusedUnsent(await first.ask(64, deadline()), code);
      assert.equal(deposits(), 1);
      assert.equal(host.engine.attempts(), attempts);
    },
  );
