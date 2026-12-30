import assert from 'node:assert/strict';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { record } from '@gyblos/gateway/contract';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { managedTransport } from '../support/gateway-buyer-transport';
import { throughGateway } from '../support/gateway-client-loopback';
import { clients } from '../support/gateway-coding-clients';
import { paidInput } from '../support/gateway-managed';
import { launch, modelId, qwenBase, tokenizer } from './channel-qwen-engine';

const contextTokens = 32768;

const question =
  'What is the capital of France? Answer in one word without tools or commands.';

async function verifyBilling(
  gateway: Awaited<ReturnType<typeof managedTransport>>['gateway'],
  id: string,
  row: unknown,
) {
  assert.ok(record(row));
  assert.equal(row.keyId, id);
  assert.equal(row.status, 'ok');
  assert.ok(typeof row.input === 'number' && row.input > 0);
  assert.ok(typeof row.output === 'number' && row.output > 0);
  const base = BigInt(row.input + 2 * row.output);
  const charge = Number((base * 1000n + 944n) / 945n);
  assert.equal(row.costMicros, charge);
  const captures = (await gateway.entries()).filter(
    (item) => item.kind === 'capture',
  );
  assert.equal(captures.length, 1);
  assert.equal(captures[0]?.ref, row.id);
  assert.equal(captures[0]?.amountMicros, charge);
  assert.equal((await gateway.balance()).heldMicros, 0);
  const sessions = await inspectBatchPool(batchPoolPathsIn(process.env));
  assert.equal(sessions.length, 1);
  const state = sessions[0]?.stored?.snapshot;
  assert.equal(state?.reservedAtomic, '0');
  assert.equal(state?.cumulativeAtomic, String((base * 104n + 99n) / 100n));
  return { input: row.input, output: row.output, charge };
}

for (const { agent, binary } of clients()) {
  void test(
    'Gateway on a signed Iroh channel with llama.cpp and ' + agent.tool,
    { timeout: 120000 },
    async (t) => {
      await launch(t, false, {
        slots: 1,
        timeoutMs: 150000,
        context: contextTokens,
      });
      const { gateway, generationCount, sent, verifyTransport } =
        await managedTransport(t, 'iroh', 'openai', {
          base: qwenBase(false) + '/v1',
          served: modelId,
          contextTokens,
          maxOutputTokens: 4096,
          buyerMeter: await tokenizer(),
          sellerMeter: await tokenizer(),
        });
      const { secret, id } = await gateway.issue(true);
      const { endpoint, statuses, result } = await throughGateway(
        {
          agent,
          binary,
          model: paidInput.model,
          question,
          key: secret,
          signal: t.signal,
        },
        (path, init) =>
          gateway.app.request(gateway.env.API_ORIGIN + path, init, gateway.env),
      );
      const summary = await gateway.summary();
      assert.ok(Array.isArray(summary.recent));
      const row: unknown = summary.recent[0];
      t.diagnostic(
        JSON.stringify({
          endpoint,
          statuses,
          opens: sent(),
          generations: generationCount(),
          events: summary.recent.length,
          status: record(row) ? row.status : null,
        }),
      );
      assert.deepEqual(statuses, [200]);
      assert.equal(result.code, 0);
      assert.ok(result.stdout.toLowerCase().includes('paris'));
      assert.ok(!result.stdout.includes(secret));
      assert.equal(generationCount(), 1);
      assert.equal(sent(), 1);
      verifyTransport();
      assert.equal(summary.recent.length, 1);
      t.diagnostic(JSON.stringify(await verifyBilling(gateway, id, row)));
      for (const value of [question, secret])
        assert.ok(!JSON.stringify(summary).includes(value));
      assert.equal(
        (
          await gateway.request(
            '/api/console/keys/revoke',
            { id },
            gateway.cookie,
          )
        ).status,
        200,
      );
      const denied = await gateway.app.request(
        gateway.env.API_ORIGIN + endpoint,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer ' + secret,
            'content-type': 'application/json',
          },
          body: '{}',
        },
        gateway.env,
      );
      assert.equal(denied.status, 401);
      assert.equal(generationCount(), 1);
    },
  );
}
