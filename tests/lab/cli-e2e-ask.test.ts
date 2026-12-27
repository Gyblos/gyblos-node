import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { LOCALHOST } from '@gyblos/config';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';

import { cliE2ePhase, cliE2eQuestions } from '../support/cli-e2e-ask';
import { multisellerLoopback } from '../support/multiseller-session';

void test('a stalled question is named by the phase its seller is waiting in', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const requestId = 'ab'.repeat(16);
  const { sellerNodeId } = f.a.terms;
  const pool = await f.options.pool();
  const phase = async (nodeId?: string) =>
    cliE2ePhase(await inspectBatchPool(f.paths), nodeId);
  assert.equal(await phase(sellerNodeId), 'quote');

  await pool.allocate(f.a.terms);
  assert.equal(await phase(sellerNodeId), 'quote');
  await pool.begin(sellerNodeId, requestId);
  assert.equal(await phase(sellerNodeId), 'opening');

  const buyer = await (await pool.backend(sellerNodeId)).create(f.a.terms);
  t.after(() => buyer.dispose());
  await buyer.open();
  await buyer.openingRecovery?.claim();
  await buyer.begin({
    requestId,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  });
  assert.equal(await phase(sellerNodeId), 'chat');
  assert.equal(await phase(), 'chat');
  assert.equal(await phase(f.b.terms.sellerNodeId), 'quote');
});

void test('a stalled question reports its phase and keeps the timeout as its cause', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const silent = createServer(() => {});
  await new Promise<void>((resolve) => silent.listen(0, LOCALHOST, resolve));
  t.after(() => {
    silent.closeAllConnections();
    silent.close();
  });
  const { port } = silent.address() as AddressInfo;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', () => timeout(200));
  const stalled = (pool: () => ReturnType<typeof f.options.inspect>) =>
    cliE2eQuestions({
      url: `http://${LOCALHOST}:${port}`,
      token: async () => 'synthetic',
      pool,
    }).ask('synthetic question');
  const reports = (message: RegExp) => (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, message);
    assert.ok(error.cause instanceof Error);
    assert.equal(error.cause.name, 'TimeoutError');
    return true;
  };
  await assert.rejects(
    stalled(f.options.inspect),
    reports(/phase: quote \(deposits: none\)/),
  );
  await assert.rejects(
    stalled(async () => assert.fail('synthetic refused read')),
    reports(/phase: unknown \(deposits: unknown\)/),
  );
});
