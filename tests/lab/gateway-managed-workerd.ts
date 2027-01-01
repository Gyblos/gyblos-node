import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { Response as EdgeResponse } from 'miniflare';

import { managedBuyer } from '@gyblos/gateway/host';
import {
  approvalFor,
  channelCost,
  grossPrices,
  priceFor,
  ratesFor,
} from '@gyblos/gateway/managed-pricing';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { batchDeferred } from '../support/batch-deferred';
import { asMap } from '../support/gateway';
import { freshSecret } from '../support/gateway-open';
import { within } from '../support/test-deadline';
import { account, connect, object } from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';
import {
  charge,
  reconcile,
  usageReply,
  type Owner,
  type Reply,
} from './managed-channel-invoice';
import { packagedSession } from './managed-channel-packaged';
import { managedChannelPeer } from './managed-channel-peer';
import { readApproval } from './managed-channel-worker';

async function paired(
  requests: [Promise<Reply>, Promise<Reply>],
  barrier: { paused: Promise<void>; release(): void },
  inspect: () => Promise<void>,
) {
  const replies = [
    requests[0].then(usageReply),
    requests[1].then(usageReply),
  ] as const;
  const drained = Promise.allSettled(replies);
  try {
    const early = await within(
      Promise.race([barrier.paused, ...requests]),
      90000,
    );
    if (early) assert.fail('Premature HTTP result ' + early.status);
    await inspect();
  } finally {
    barrier.release();
    await drained;
  }
  return Promise.all(replies);
}

void test('each invited reply is consumed before a slower sibling finishes', async () => {
  const send = (id: string) =>
    EdgeResponse.json(
      { usage: { prompt_tokens: 15, completion_tokens: 3 } },
      { headers: { 'x-request-id': id } },
    );
  for (const first of [0, 1]) {
    const released = batchDeferred<void>();
    const quick = send('fast');
    let read = false;
    const early = released.promise.then(() => quick);
    const late = released.promise.then(async () => {
      await setImmediate();
      read = quick.bodyUsed;
      return send('slow');
    });
    const values = await paired(
      first === 0 ? [early, late] : [late, early],
      { paused: Promise.resolve(), release: () => released.resolve() },
      async () => {},
    );
    assert.equal(values[first]?.id, 'fast');
    assert.equal(read, true);
  }
});

const reconcileManaged =
  (cachedInputAtomicPerMtok?: string, packaged = false) =>
  async (t: TestContext) => {
    await using dir = await mkdtempDisposable(
      join(tmpdir(), 'invited-native-'),
    );
    await using cleanup = new AsyncDisposableStack();
    const width = packaged ? 1 : 2;
    const peer = await managedChannelPeer(t, cachedInputAtomicPerMtok, width);
    const price = {
      ...peer.prices,
      alias: 'shared',
      model: peer.model,
      maxInputTokens: 2048,
      maxOutputTokens: peer.maxTokens,
    };
    const slot = {
      id: 'managed-' + peer.seller,
      secret: freshSecret(),
      nativeCapacity: width,
    };
    const provider = freshSecret();
    let external = 0;
    const { edge, github } = await startWorker(dir.path, {
      invitees: [213, 318],
      buyers: [
        {
          seller: peer.seller,
          secret: slot.secret,
          models: [price],
          capacity: slot.nativeCapacity,
          transport: 'native',
        },
      ],
      upstream(request) {
        assert.ok(
          request.headers.get('authorization') === 'Bearer ' + provider,
        );
        external++;
        return EdgeResponse.json({
          choices: [{ message: { role: 'assistant', content: 'synthetic' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        });
      },
    });
    cleanup.defer(() => edge.dispose());
    await migrate(edge, 'gateway', 'DB');
    const db = await edge.getD1Database('DB');
    const buyer = managedBuyer(
      {
        GATEWAY_ACCOUNT: slot.id,
        GATEWAY_TOKEN: slot.secret,
        GATEWAY_MANAGED_BUYER_PORT: new URL(peer.url).port,
        GATEWAY_MANAGED_BUYER_KEY: peer.key,
        GATEWAY_MANAGED_MODELS: JSON.stringify([peer.model]),
        GATEWAY_MANAGED_CAPACITY: String(slot.nativeCapacity),
      },
      async (request) => {
        assert.equal(new URL(request.url).origin, peer.url);
        return fetch(request);
      },
    );
    cleanup.defer(() => buyer.close());
    const pipe = await connect(edge, slot, buyer.run);
    cleanup.defer(() => pipe.close());
    const [a, b] = await Promise.all([
      account(edge, github, 213, true),
      account(edge, github, 318, true),
    ]);
    const context = 'Context for the second example. '.repeat(40);
    const ask = (owner: Owner, operation: string) =>
      owner.ask(
        {
          model: 'managed/' + price.alias,
          messages: [
            {
              role: 'user',
              content:
                (owner === b ? context : '') +
                'Repeat blue 200 times with spaces. No introduction.',
            },
          ],
          max_tokens: peer.maxTokens,
        },
        operation,
      );
    assert.equal((await ask(a, 'empty')).status, 402);
    assert.equal(peer.snapshot().generations, 0);
    const ceiling = ratesFor(price).maxChargeMicros;
    for (const owner of [a, b]) {
      const ref = randomUUID();
      const initial = owner === a ? ceiling : 3 * ceiling;
      const seed = await db
        .prepare(
          "INSERT INTO credit_ledger (operation,owner,kind,ref,amount,available,held,created) SELECT ?,reference_id,'topup',?,?,?,0,? FROM apikey WHERE id=?",
        )
        .bind('topup/' + ref, ref, initial, initial, Date.now(), owner.keyId)
        .run();
      assert.equal(seed.meta.changes, 1);
    }
    const simultaneous = async () => {
      const barrier = peer.pauseNext(2);
      return paired([ask(a, 'same'), ask(b, 'same')], barrier, async () => {
        for (const owner of [a, b]) {
          const balance = await object(await owner.call('credits'));
          assert.equal(balance.heldMicros, ceiling);
        }
      });
    };
    const [one, two] = packaged
      ? [
          await usageReply(await ask(a, 'same')),
          await usageReply(await ask(b, 'same')),
        ]
      : await simultaneous();
    const first = await charge(a, one, price);
    const second = await charge(b, two, price);
    if (cachedInputAtomicPerMtok === undefined) {
      assert.equal(first.counts.cachedInputTokens, undefined);
      assert.equal(second.counts.cachedInputTokens, undefined);
    } else {
      assert.ok(first.counts.cachedInputTokens !== undefined);
      assert.ok(second.counts.cachedInputTokens !== undefined);
    }
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.counts.input, second.counts.input);
    assert.notEqual(first.approved, second.approved);
    const channel = peer.snapshot().channelId;
    assert.ok(channel);
    assert.equal(peer.snapshot().peak, width);
    await object(
      await a.call('connections', {
        provider: 'openai',
        model: 'fixture',
        secret: provider,
      }),
    );
    const byok = {
      model: 'openai/fixture',
      messages: [{ role: 'user', content: 'local' }],
    };
    await object(await a.ask(byok, 'own-provider'));
    assert.equal((await b.ask(byok, 'own-provider')).status, 404);
    assert.equal(external, 1);
    await reconcile(a, ceiling, [first]);
    await reconcile(b, 3 * ceiling, [second]);
    await object(await a.call('keys/revoke', { id: a.keyId }));
    assert.equal((await ask(a, 'revoked')).status, 401);
    await peer.restart({ cacheUsage: true });
    const replay = await ask(b, 'same');
    assert.equal(replay.status, 409);
    assert.equal(replay.headers.get('x-request-id'), second.id);
    assert.equal(peer.snapshot().generations, 2);
    const last = await charge(
      b,
      await usageReply(await ask(b, 'after-restart')),
      price,
    );
    const reads = last.counts.cachedInputTokens;
    assert.ok(
      reads !== undefined && reads > 0 && reads <= last.counts.input,
      'The repeated prefix must carry measured cache reads after the restart',
    );
    assert.equal(reads, peer.snapshot().lastEngineReads);
    const ordinary = { input: last.counts.input, output: last.counts.output };
    if (cachedInputAtomicPerMtok === undefined) {
      assert.equal(last.cost, priceFor(price, ordinary));
      assert.equal(last.approved, channelCost(price, ordinary));
    } else {
      assert.ok(last.cost < priceFor(price, ordinary));
      assert.ok(last.approved < channelCost(price, ordinary));
    }
    await reconcile(b, 3 * ceiling, [second, last]);
    await peer.restart();
    const rollback = await charge(
      b,
      await usageReply(await ask(b, 'rollback')),
      price,
    );
    assert.ok((peer.snapshot().lastEngineReads ?? 0) > 0);
    assert.equal(
      rollback.counts.cachedInputTokens,
      cachedInputAtomicPerMtok === undefined
        ? undefined
        : peer.snapshot().lastEngineReads,
    );
    await reconcile(a, ceiling, [first]);
    await reconcile(b, 3 * ceiling, [second, last, rollback]);
    const state = peer.snapshot();
    assert.equal(state.generations, 4);
    assert.equal(state.approvals, 4);
    assert.equal(state.channelId, channel);
    assert.equal(state.reservedAtomic, '0');
    const lines = [first, second, last, rollback];
    const recovered = [];
    const lookup = db.prepare(
      'SELECT approved,cumulative,deposit FROM managed_calls WHERE id=?',
    );
    for (const line of lines) {
      const stored = await lookup.bind(line.id).first();
      assert.ok(stored);
      assert.equal(stored.approved, String(line.approved));
      const receipt = await readApproval(buyer, peer, price, line.id, t.signal);
      assert.equal(receipt.status, 200);
      const frame = await asMap(receipt);
      assert.equal(frame.lineId, line.id);
      const verified = approvalFor(frame, price, price.maxOutputTokens);
      assert.equal(verified.input, line.counts.input);
      assert.equal(verified.output, line.counts.output);
      assert.equal(verified.cachedInputTokens, line.counts.cachedInputTokens);
      assert.equal(verified.costMicros, line.cost);
      assert.equal(verified.approvedAtomic, stored.approved);
      const { cumulativeAtomic, depositAtomic } = verified;
      assert.equal(cumulativeAtomic, stored.cumulative);
      assert.equal(depositAtomic, stored.deposit);
      recovered.push({ ...line, cumulativeAtomic, depositAtomic });
    }
    const prices = grossPrices(price);
    const bilateral = await peer.reconcileReceipts(channel, prices, recovered);
    const [oneLine, twoLine, ...rest] = recovered;
    assert.ok(oneLine && twoLine);
    const cumulativeAtomic = String(BigInt(oneLine.cumulativeAtomic) + 1n);
    const depositAtomic = String(BigInt(oneLine.depositAtomic) + 1n);
    for (const mismatch of [
      [
        { ...oneLine, id: second.id },
        { ...twoLine, id: first.id },
      ],
      [{ ...oneLine, cumulativeAtomic }, twoLine],
      [{ ...oneLine, depositAtomic }, twoLine],
    ])
      await assert.rejects(
        peer.reconcileReceipts(channel, prices, [...mismatch, ...rest]),
        assert.AssertionError,
      );
    assert.deepEqual(peer.snapshot(), state);
    const summary = JSON.stringify(await object(await b.call('summary')));
    for (const secret of [
      a.secret,
      b.secret,
      a.keyId,
      first.id,
      provider,
      peer.key,
      slot.secret,
    ])
      assert.ok(!summary.includes(secret));
    await object(await b.call('keys/revoke', { id: b.keyId }));
    assert.equal((await ask(b, 'revoked')).status, 401);
    assert.equal(external, 1);
    github.check();
    const approved = lines.reduce((sum, line) => sum + line.approved, 0n);
    if (packaged)
      await packagedSession(
        peer.portfolio,
        channel,
        approved,
        BUYER_CHANNEL_STATES.OPEN,
      );
    const settled = await peer.settle();
    assert.equal(settled.chargedAtomic, String(approved));
    assert.equal(settled.refundedAtomic, String(1000000n - approved));
    if (packaged)
      await packagedSession(
        peer.portfolio,
        channel,
        approved,
        BUYER_CHANNEL_STATES.CLOSED,
      );
    t.diagnostic(
      JSON.stringify({
        cachedInputAtomicPerMtok: cachedInputAtomicPerMtok ?? null,
        spending: lines.reduce((sum, line) => sum + line.cost, 0),
        approved: settled.chargedAtomic,
        bilateral,
        packaged,
        lines: lines.map((line) => ({
          input: line.counts.input,
          output: line.counts.output,
          cached: line.counts.cachedInputTokens ?? null,
          captured: line.cost,
          approved: String(line.approved),
        })),
        refund: settled.refundedAtomic,
        peak: state.peak,
        external,
      }),
    );
  };

void test(
  'two invited OAuth accounts reconcile one native channel on workerd across key revocation and a local buyer restart',
  { timeout: 360000 },
  reconcileManaged(),
);

void test(
  'a signed cache rate survives endpoint restarts and reduces both the approval and the Activity charge',
  { timeout: 360000 },
  reconcileManaged('2000000'),
);

if (process.env.GYBLOS_LAB_GATEWAY_READERS === '1') {
  for (const rate of [undefined, '2000000'])
    void test(
      'packaged buyers check a copy of the managed session/6 with ' +
        (rate ? 'discounted' : 'ordinary') +
        ' cache pricing',
      { timeout: 360000 },
      reconcileManaged(rate, true),
    );
}
