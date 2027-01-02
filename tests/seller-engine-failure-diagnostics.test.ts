import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_CHANNEL_DIAGNOSTICS as CHANNEL } from '@gyblos/node/constants';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchSessionRequest,
  buildBatchExecutionRequest,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_ERROR_CODES,
  REQUEST_OPTIONS,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';

const CANARY = 'CANARY_PROVIDER_TEXT';

void test('a paid engine failure records its class on this machine, and the buyer sees only the engine code', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const registry: BatchSellerRegistry = {
    list: async () => [],
    permits: async () => true,
    backend: () => ({
      inspect: async () => ({
        terms: rig.terms,
        snapshot: rig.seller().snapshot(),
        pending: false,
        recoverable: false,
        lastActivity: 0,
      }),
      create: async () => rig.seller(),
    }),
    async dispose() {},
  };
  const records: DiagnosticRecord[] = [];
  const host = await startSellerSessionHost({
    registry,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
    diagnostics: (record) => records.push(record),
  });
  t.after(host.close);
  await rig.open();
  let index = 0;
  const names = [REQUEST_OPTIONS.SEED];
  offers.live.offer = { ...offers.live.offer, options: names };
  const fail = async (
    failure: Error,
    options?: { seed: number },
    expected: string = PAID_EXECUTION_CODES.ENGINE,
  ) => {
    records.length = 0;
    offers.generate(async () => {
      throw failure;
    });
    const execution = buildBatchExecutionRequest(
      rig.seller().snapshot().channelId,
      await offers.quote(++index, options ? { options: names } : {}),
      { ...offers.input, ...(options && { options }) },
    );
    await rig.buyer.begin(await batchSessionRequest(execution));
    const seen: unknown = await host.service
      .exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: execution.requestId,
          method: BATCH_METHODS.EXECUTE,
          params: execution,
        }),
        rig.terms.buyerNodeId,
        new AbortController().signal,
        async () => {},
      )
      .catch((error: unknown) => error);
    assert.equal(await rig.buyer.releaseAbandoned?.(async () => true), true);
    assert.ok(seen instanceof Error);
    assert.equal('code' in seen && seen.code, expected);
    assert.equal(seen.message, expected);
    assert.doesNotMatch(JSON.stringify(records), new RegExp(CANARY));
    return records.map((record) => record.code);
  };
  for (const code of Object.values(ENGINE_ERROR_CODES)) {
    const failure = new EngineError(code);
    failure.message = CANARY;
    assert.deepEqual(await fail(failure), [PAID_EXECUTION_CODES.ENGINE, code]);
    assert.equal(records[0]!.phase, CHANNEL.modelPhase);
    assert.equal(records[1]!.correlationId, records[0]!.correlationId);
  }
  assert.deepEqual(await fail(new Error(CANARY)), [
    PAID_EXECUTION_CODES.ENGINE,
  ]);
  assert.deepEqual(
    await fail(Object.assign(new Error(CANARY), { code: CANARY })),
    [PAID_EXECUTION_CODES.ENGINE],
  );
  const { REJECTED } = ENGINE_ERROR_CODES;
  const { UNSUPPORTED } = PAID_EXECUTION_CODES;
  assert.deepEqual(
    await fail(new EngineError(REJECTED), { seed: 7 }, UNSUPPORTED),
    [UNSUPPORTED, REJECTED],
  );
  assert.deepEqual(
    records.map(({ level }) => level),
    [DIAGNOSTIC_LEVELS.WARN, DIAGNOSTIC_LEVELS.ERROR],
  );
});
