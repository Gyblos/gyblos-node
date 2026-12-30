import assert from 'node:assert/strict';
import test from 'node:test';

import { executeWelcome } from '@gyblos/buyer/welcome-execution';
import { createCreditsApp } from '@gyblos/free-credits/app';
import { CREDIT_CODES } from '@gyblos/free-credits/constants';
import { createD1Orm } from '@gyblos/free-credits/d1-client';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { FREE_CREDIT } from '@gyblos/protocol/constants';
import { signingBytes } from '@gyblos/protocol/signing';

import {
  buyer,
  CLIENT_IP,
  gyblos,
  limiter,
  ORIGIN,
  seller,
  type CreditsFixture,
} from './support/free-credits-fixture';
import {
  BUDGET,
  claimedFixture,
  remaining,
  reportBody,
  reserveBody,
  USE_A,
} from './support/free-credits-usage-helpers';
import { welcomeFixture } from './support/welcome-spending';

function restartedService(credit: CreditsFixture) {
  const app = createCreditsApp({
    database: createD1Orm(credit.sqlite),
    config: credit.terms,
    signer: gyblos.signer,
    limiters: { ip: limiter(true), grant: limiter(true) },
    now: () => credit.clock.now,
    randomHex: () => assert.fail('no new grant'),
  });
  return (path: string, data: unknown) =>
    app.request(new URL(path, ORIGIN).href, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'cf-connecting-ip': CLIENT_IP,
      },
      body: JSON.stringify(data),
    });
}

async function v2Signature(
  kind: 'use' | 'reserve' | 'report',
  payload: unknown,
) {
  const signer = kind === 'use' ? buyer : seller;
  const bytes = signingBytes(`gyblos/free-credit-${kind}/v2\n`, payload);
  return Buffer.from(await signer.signer(bytes)).toString('base64');
}

void test('a fresh Worker accepts the original v2 report after a lost reserve reply and refunds once', async (t) => {
  const { credit, grant } = await claimedFixture();
  t.after(() => credit.sqlite.raw.close());
  const reserve = await reserveBody(grant);
  const { use } = reserve;
  assert.deepEqual(Object.keys(use).sort(), [
    'grantId',
    'inputUsdMicrosPerMillion',
    'maxUsdMicros',
    'modelId',
    'outputUsdMicrosPerMillion',
    'seller',
    'useId',
  ]);
  assert.equal(reserve.useSignature, await v2Signature('use', use));
  assert.equal(reserve.sellerSignature, await v2Signature('reserve', use));
  await credit.post(FREE_CREDIT.reservePath, reserve);
  assert.equal(remaining(credit), BUDGET - 4096);
  const reload = restartedService(credit);
  const duplicate = await reload(FREE_CREDIT.reservePath, reserve);
  assert.equal(duplicate.status, 409);
  assert.equal(
    (await duplicate.json()).error,
    CREDIT_CODES.USE_ALREADY_RECORDED,
  );
  const { sellerSignature, ...report } = await reportBody(USE_A, 7);
  assert.deepEqual(Object.keys(report).sort(), [
    'inputTokens',
    'outputTokens',
    'seller',
    'useId',
  ]);
  assert.equal(sellerSignature, await v2Signature('report', report));
  const body = { ...report, sellerSignature };
  const extended = await reload(FREE_CREDIT.reportPath, {
    ...body,
    cachedInputTokens: 0,
  });
  assert.ok(extended.status === 400 || extended.status === 403);
  assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
  assert.equal(remaining(credit), BUDGET - 4096);
  const settled = await reload(FREE_CREDIT.reportPath, body);
  assert.equal(settled.status, 200);
  assert.deepEqual(await settled.json(), {
    useId: USE_A,
    refundedUsdMicros: 4089,
  });
  const again = await restartedService(credit)(FREE_CREDIT.reportPath, body);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, CREDIT_CODES.USE_ALREADY_REPORTED);
  assert.equal(remaining(credit), BUDGET - 7);
  assert.equal(credit.dump('credit_reservations').length, 1);
});

for (const loss of ['reserve', 'report'] as const) {
  void test(`a lost ${loss} reply preserves one v2 hold or charge and never authorizes wallet spending`, async (t) => {
    const { calls, credit, request, peer, serve } = await welcomeFixture();
    t.after(() => credit.sqlite.raw.close());
    const { offer } = request.quote;
    const keys = await createBuyerApiKeys({
      scope: {
        network: offer.network,
        mint: offer.mint,
        payer: '2'.repeat(32),
      },
      files: { read: async () => undefined, write: async () => {} },
    });
    t.after(() => keys.close());
    const key = await keys.create('Synthetic', '5000');
    const permission = keys.operation(key.id);
    const { reservePath, reportPath } = FREE_CREDIT;
    const reports: unknown[] = [];
    let lost = false;
    const original = credit.post;
    t.mock.method(credit, 'post', async (path: string, data: unknown) => {
      if (path === reportPath) reports.push(data);
      const result = await original(path, data);
      if (!lost && path === (loss === 'reserve' ? reservePath : reportPath)) {
        lost = true;
        throw new Error('synthetic lost reply');
      }
      return result;
    });
    const signal = AbortSignal.timeout(5000);
    const answer = executeWelcome({
      signal,
      permission,
      modelId: offer.selection.modelId,
      nodeId: offer.nodeId,
      input: {
        messages: request.input.messages,
        maxTokens: request.input.maxTokens,
      },
      sign: buyer.signer,
      balance: async () => ({
        grant: request.credit!.grant,
        valueUsdMicros: 1000,
      }),
      select: async () => ({ nodeId: offer.nodeId, quote: request.quote }),
      execute: async (_winner, body) => {
        const response = await serve().respond(body, peer, signal);
        if (!response.result) throw new Error('credit rejected');
        return response.result;
      },
      beforeExecute() {},
      turn: async () => false,
    });
    if (loss === 'reserve') {
      await assert.rejects(answer, /credit rejected/);
      assert.deepEqual(calls, [reservePath]);
      assert.equal(remaining(credit), BUDGET - 1000);
      assert.equal(credit.dump('credit_reservations')[0]?.state, 'reserved');
    } else {
      assert.equal(Object.hasOwn(await answer, 'payment'), false);
      assert.deepEqual(calls, [
        reservePath,
        'generate',
        reportPath,
        reportPath,
      ]);
      assert.deepEqual(reports[0], reports[1]);
      assert.equal(credit.dump('credit_reservations')[0]?.state, 'reported');
      assert.equal(remaining(credit), BUDGET - 18);
    }
    assert.equal(lost, true);
    assert.equal(permission.maximum(), '0');
    const [snapshot] = (await keys.snapshot()).keys;
    assert.equal(snapshot?.spentAtomic, '0');
    assert.equal(snapshot?.reservedAtomic, '0');
  });
}
