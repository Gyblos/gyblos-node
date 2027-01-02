import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { record } from '@gyblos/gateway/contract';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { asMap } from './support/gateway';
import { managedTransport } from './support/gateway-buyer-transport';
import { paidInput } from './support/gateway-managed';
import { NATIVE_CAPABILITY } from './support/native-runtime';

async function activeChannel() {
  const entries = await inspectBatchPool(batchPoolPathsIn(process.env));
  assert.equal(entries.length, 1);
  const snapshot = entries[0]?.stored?.snapshot;
  assert.ok(snapshot?.channelId);
  assert.equal(snapshot.reservedAtomic, '0');
  return snapshot;
}

for (const mode of ['https', 'iroh', 'both'] as const) {
  for (const engine of ['openai', 'ollama'] as const) {
    void test(
      'shared gateway buyer lists and streams ' +
        engine +
        ' via ' +
        mode +
        ' with one local channel',
      { skip: mode === 'https' ? false : NATIVE_CAPABILITY.transportSkip },
      async (t) => {
        const { gateway, generationCount, sent, verifyTransport, answer } =
          await managedTransport(t, mode, engine);
        const key = await gateway.spend();
        const models = await asMap(
          await gateway.request('/v1/models', undefined, '', key),
        );
        assert.ok(Array.isArray(models.data));
        assert.ok(
          models.data
            .filter(record)
            .some(
              (item) =>
                item.id === paidInput.model && item.funding === 'credits',
            ),
        );
        assert.equal(sent(), 0);
        assert.equal(generationCount(), 0);
        const input = { ...paidInput, max_tokens: 16 };
        const first = await gateway.post(key, input);
        assert.equal(first.status, 200, await first.clone().text());
        const body = await asMap(first);
        assert.equal(body.model, paidInput.model);
        assert.ok(Array.isArray(body.choices));
        assert.equal(body.choices[0].message.content, answer);
        assert.equal(body.gyblos_payment, undefined);
        assert.equal(sent(), 1);
        const before = await activeChannel();
        assert.ok(BigInt(before.cumulativeAtomic) > 0n);
        const anotherKey = await gateway.spend();
        const second = await gateway.post(anotherKey, {
          ...input,
          stream: true,
        });
        assert.equal(second.status, 200);
        assert.match(
          second.headers.get('content-type') ?? '',
          /^text\/event-stream/,
        );
        const text = await second.text();
        assert.ok(text.includes(answer));
        assert.ok(text.includes('[DONE]'));
        assert.ok(!text.includes('gyblos_payment'));
        assert.equal(sent(), 1);
        const after = await activeChannel();
        assert.equal(after.channelId, before.channelId);
        assert.equal(
          BigInt(after.cumulativeAtomic),
          BigInt(before.cumulativeAtomic) * 2n,
        );
        assert.equal(generationCount(), 2);
        assert.equal(gateway.calls.length, 2);
        assert.equal(
          (await gateway.entries()).filter((item) => item.kind === 'capture')
            .length,
          2,
        );
        verifyTransport();
      },
    );
  }
}
