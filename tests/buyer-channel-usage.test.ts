import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import {
  readChannelUsage,
  recordChannelClosed,
  recordChannelModel,
  withChannelUsage,
} from '@gyblos/node/buyer-channel-usage';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  BUYER_CHANNEL_STATES,
  BUYER_CHANNEL_USAGE,
  BUYER_CHANNEL_USAGE_DIAGNOSTICS,
} from '@gyblos/node/constants';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { multisellerLoopback } from './support/multiseller-session';

const CHANNEL = '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';

async function opened() {
  const f = await multisellerLoopback(null);
  const recorded: [string, string][] = [];
  const buyer = withChannelUsage(
    createBuyerSessionPool({
      ...f.options,
      policy: {
        ...f.options.policy,
        renewalBudgetAtomic: '30000',
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      },
    }),
    async (nodeId, model) => {
      recorded.push([nodeId, model]);
      await recordChannelModel(f.paths, nodeId, model);
    },
    undefined,
  );
  const quote = await f.offers[0]!.quote(1);
  await buyer.execute(quote, f.offers[0]!.input, new AbortController().signal);
  await buyer.close();
  return { f, recorded, model: quote.offer.selection.modelId };
}

void test('a paid request on a pool channel records the model it used, outside the payment journal', async (t) => {
  const { f, recorded, model } = await opened();
  t.after(f.close);
  const sellerNodeId = f.a.terms.sellerNodeId;
  assert.deepEqual(recorded, [[sellerNodeId, model]]);
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const [row] = await listBuyerChannels(environment, f.a.now());
  assert.deepEqual(row?.models, [model]);
  assert.equal(row?.closedAt, null);
  const channelPaths = batchPoolChannelPaths(f.paths, sellerNodeId);
  assert.doesNotMatch(await readFile(channelPaths.state, 'utf8'), /usage/);
  assert.doesNotMatch(await readFile(f.paths.state, 'utf8'), /"models"/);
});

void test('the used models stay distinct, most recent first, bounded, and start over for a new channel', async (t) => {
  const { f } = await opened();
  t.after(f.close);
  const nodeId = f.a.terms.sellerNodeId;
  const paths = batchPoolChannelPaths(f.paths, nodeId);
  const write = (channelId: string, models: string[]) =>
    writeFile(
      paths.usage,
      JSON.stringify({
        version: BUYER_CHANNEL_USAGE.version,
        channelId,
        models,
        closedAt: null,
      }),
      { mode: 0o600 },
    );
  const current = (await readChannelUsage(f.paths, nodeId))!.channelId;
  const many = Array.from(
    { length: BUYER_CHANNEL_USAGE.maxModels },
    (_, index) => 'model-' + index,
  );
  await write(current, many);
  await recordChannelModel(f.paths, nodeId, 'model-3');
  let usage = await readChannelUsage(f.paths, nodeId);
  assert.equal(usage?.models[0], 'model-3');
  assert.equal(usage?.models.length, BUYER_CHANNEL_USAGE.maxModels);
  await recordChannelModel(f.paths, nodeId, 'fresh');
  usage = await readChannelUsage(f.paths, nodeId);
  assert.deepEqual(usage?.models.slice(0, 2), ['fresh', 'model-3']);
  assert.equal(usage?.models.length, BUYER_CHANNEL_USAGE.maxModels);
  await write(CHANNEL, ['stale']);
  await recordChannelModel(f.paths, nodeId, 'fresh');
  assert.deepEqual((await readChannelUsage(f.paths, nodeId))?.models, [
    'fresh',
  ]);
  await recordChannelModel(f.paths, nodeId, 'x'.repeat(1000));
  assert.deepEqual((await readChannelUsage(f.paths, nodeId))?.models, [
    'fresh',
  ]);
});

void test('a close time is kept once for its channel and a malformed usage file reads as none', async (t) => {
  const { f } = await opened();
  t.after(f.close);
  const nodeId = f.a.terms.sellerNodeId;
  const channelId = (await readChannelUsage(f.paths, nodeId))!.channelId;
  await recordChannelClosed(f.paths, nodeId, channelId, 1_000);
  await recordChannelClosed(f.paths, nodeId, channelId, 2_000);
  assert.equal((await readChannelUsage(f.paths, nodeId))?.closedAt, 1_000);
  await writeFile(batchPoolChannelPaths(f.paths, nodeId).usage, '{"x":1}');
  assert.equal(await readChannelUsage(f.paths, nodeId), null);
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const [row] = await listBuyerChannels(environment, f.a.now());
  assert.deepEqual(row?.models, []);
  assert.equal(row?.closedAt, null);
});

void test('a closed channel lists the time the buyer first saw it closed, and keeps its models', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = withChannelUsage(
    createBuyerSessionPool({
      ...f.options,
      policy: {
        ...f.options.policy,
        renewalBudgetAtomic: '30000',
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      },
    }),
    (nodeId, model) => recordChannelModel(f.paths, nodeId, model),
    undefined,
  );
  const quote = await f.offers[0]!.quote(1);
  await buyer.execute(quote, f.offers[0]!.input, new AbortController().signal);
  const sellerNodeId = f.a.terms.sellerNodeId;
  await buyer.closeChannel(sellerNodeId, new AbortController().signal);
  await buyer.close();
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const first = f.a.now();
  const [closed] = await listBuyerChannels(environment, first);
  assert.equal(closed?.state, BUYER_CHANNEL_STATES.CLOSED);
  assert.equal(closed?.closedAt, first);
  assert.deepEqual(closed?.models, [quote.offer.selection.modelId]);
  const [later] = await listBuyerChannels(environment, first + 60_000);
  assert.equal(later?.closedAt, first);
});

void test('a closed channel the buyer never recorded counts as closed no later than its end', async (t) => {
  const f = await multisellerLoopback(null);
  t.after(f.close);
  const buyer = createBuyerSessionPool({
    ...f.options,
    policy: {
      ...f.options.policy,
      renewalBudgetAtomic: '30000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  await buyer.execute(
    await f.offers[0]!.quote(1),
    f.offers[0]!.input,
    new AbortController().signal,
  );
  const sellerNodeId = f.a.terms.sellerNodeId;
  await buyer.closeChannel(sellerNodeId, new AbortController().signal);
  await buyer.close();
  const environment = { GYBLOS_HOME: join(f.a.root, 'multi') };
  const late = f.a.terms.expiresAt + 5 * 60 * 60 * 1000;
  const [closed] = await listBuyerChannels(environment, late);
  assert.equal(closed?.state, BUYER_CHANNEL_STATES.CLOSED);
  assert.equal(closed?.closedAt, f.a.terms.expiresAt);
  assert.deepEqual(closed?.models, []);
});

void test('only protocol model ids are stored, so the usage file always fits its read limit', async (t) => {
  const { f } = await opened();
  t.after(f.close);
  const nodeId = f.a.terms.sellerNodeId;
  const before = await readChannelUsage(f.paths, nodeId);
  await recordChannelModel(f.paths, nodeId, 'é'.repeat(128));
  await recordChannelModel(f.paths, nodeId, 'bad model');
  assert.deepEqual(await readChannelUsage(f.paths, nodeId), before);
  const longest = (index: number) =>
    String(index).padEnd(PUBLIC_RECORD_LIMITS.maxIdentifierCharacters, 'x');
  for (let index = 0; index < BUYER_CHANNEL_USAGE.maxModels; index++)
    await recordChannelModel(f.paths, nodeId, longest(index));
  const usage = await readChannelUsage(f.paths, nodeId);
  assert.equal(usage?.models.length, BUYER_CHANNEL_USAGE.maxModels);
  assert.equal(usage?.models[0], longest(BUYER_CHANNEL_USAGE.maxModels - 1));
});

void test('a failed usage write never changes the paid result or the close, and reports only its code', async () => {
  const records: DiagnosticRecord[] = [];
  let closed = 0;
  const pool = withChannelUsage(
    {
      execute: async (quote: {
        offer: { nodeId: string; selection: { modelId: string } };
      }) => 'paid-result-' + quote.offer.nodeId,
      close: async () => {
        closed++;
      },
    },
    async () => {
      throw new Error('private-canary');
    },
    (record) => records.push(record),
  );
  assert.equal(
    await pool.execute({
      offer: { nodeId: 'ab', selection: { modelId: 'qwen3-0.6b' } },
    }),
    'paid-result-ab',
  );
  await pool.close();
  assert.equal(closed, 1);
  assert.deepEqual(
    records.map((record) => record.code),
    [BUYER_CHANNEL_USAGE_DIAGNOSTICS.codes.WRITE_FAILED],
  );
  assert.equal(
    records[0]?.component,
    BUYER_CHANNEL_USAGE_DIAGNOSTICS.component,
  );
  assert.equal(records[0]?.phase, BUYER_CHANNEL_USAGE_DIAGNOSTICS.phases.WRITE);
  assert.doesNotMatch(JSON.stringify(records), /private-canary|qwen3/);
});
