import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import { Response as EdgeResponse } from 'miniflare';

import { record } from '@gyblos/gateway/contract';
import { managedBuyer } from '@gyblos/gateway/host';
import {
  approvalFor,
  channelCost,
  priceFor,
  ratesFor,
  type ManagedPrice,
} from '@gyblos/gateway/managed-pricing';
import { usage } from '@gyblos/gateway/usage';

import { batchDeferred } from '../support/batch-deferred';
import { asMap } from '../support/gateway';
import { freshSecret } from '../support/gateway-open';
import { within } from '../support/test-deadline';
import { account, connect, object } from './gateway-workerd-client';
import { migrate, startWorker } from './gateway-workerd-runtime';
import { managedChannelPeer } from './managed-channel-peer';
import { readApproval } from './managed-channel-worker';

type Owner = Awaited<ReturnType<typeof account>>;
type Reply = Awaited<ReturnType<Owner['ask']>>;

async function usageReply(reply: Reply) {
  const id = reply.headers.get('x-request-id');
  assert.ok(id);
  const body = await object(reply);
  assert.ok(!('gyblos_payment' in body));
  const counts = usage(body);
  assert.ok(counts && counts.input > 0 && counts.output > 0);
  return { id, counts };
}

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

async function charge(
  owner: Owner,
  { id, counts }: Awaited<ReturnType<typeof usageReply>>,
  price: ManagedPrice,
) {
  const cost = priceFor(price, counts);
  const { recent } = await object(await owner.call('summary'));
  assert.ok(Array.isArray(recent));
  const rows = recent.filter(record).filter((event) => event.id === id);
  assert.equal(rows.length, 1);
  const event = rows[0]!;
  assert.equal(event.keyId, owner.keyId);
  assert.equal(event.status, 'ok');
  assert.equal(event.input, counts.input);
  assert.equal(event.output, counts.output);
  assert.equal(event.cachedInputTokens, counts.cachedInputTokens ?? null);
  assert.equal(event.costMicros, cost);
  assert.equal(event.heldMicros, 0);
  return { id, cost, approved: channelCost(price, counts), counts };
}

type Charge = Awaited<ReturnType<typeof charge>>;
async function reconcile(owner: Owner, initial: number, charges: Charge[]) {
  const balance = await object(await owner.call('credits'));
  const spent = charges.reduce((total, line) => total + line.cost, 0);
  assert.equal(balance.availableMicros, initial - spent);
  assert.equal(balance.heldMicros, 0);
  assert.deepEqual(balance.methods, []);
  assert.ok(Array.isArray(balance.entries));
  const captures = balance.entries
    .filter(record)
    .filter((row) => row.kind === 'capture');
  assert.equal(captures.length, charges.length);
  for (const line of charges) {
    const matching = captures.filter((row) => row.ref === line.id);
    assert.equal(matching.length, 1);
    assert.equal(matching[0]!.amountMicros, line.cost);
  }
}

void test(
  'two invited OAuth accounts reconcile one native channel on workerd across key revocation and a local buyer restart',
  { timeout: 360000 },
  async (t) => {
    await using dir = await mkdtempDisposable(
      join(tmpdir(), 'invited-native-'),
    );
    await using cleanup = new AsyncDisposableStack();
    const peer = await managedChannelPeer(t);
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
      nativeCapacity: 2,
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
      const initial = owner === a ? ceiling : 2 * ceiling;
      const seed = await db
        .prepare(
          "INSERT INTO credit_ledger (operation,owner,kind,ref,amount,available,held,created) SELECT ?,reference_id,'topup',?,?,?,0,? FROM apikey WHERE id=?",
        )
        .bind('topup/' + ref, ref, initial, initial, Date.now(), owner.keyId)
        .run();
      assert.equal(seed.meta.changes, 1);
    }
    const barrier = peer.pauseNext(2);
    const [one, two] = await paired(
      [ask(a, 'same'), ask(b, 'same')],
      barrier,
      async () => {
        for (const owner of [a, b]) {
          const balance = await object(await owner.call('credits'));
          assert.equal(balance.heldMicros, ceiling);
        }
      },
    );
    const first = await charge(a, one, price);
    const second = await charge(b, two, price);
    assert.equal(first.counts.cachedInputTokens, undefined);
    assert.equal(second.counts.cachedInputTokens, undefined);
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.counts.input, second.counts.input);
    assert.notEqual(first.approved, second.approved);
    const channel = peer.snapshot().channelId;
    assert.ok(channel);
    assert.equal(peer.snapshot().peak, 2);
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
    await reconcile(b, 2 * ceiling, [second]);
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
    assert.equal(last.cost, priceFor(price, ordinary));
    assert.equal(last.approved, channelCost(price, ordinary));
    await reconcile(a, ceiling, [first]);
    await reconcile(b, 2 * ceiling, [second, last]);
    const state = peer.snapshot();
    assert.equal(state.generations, 3);
    assert.equal(state.approvals, 3);
    assert.equal(state.channelId, channel);
    assert.equal(state.reservedAtomic, '0');
    const lines = [first, second, last];
    for (const line of lines) {
      const approved = await db
        .prepare('SELECT approved FROM managed_calls WHERE id=?')
        .bind(line.id)
        .first('approved');
      assert.equal(approved, String(line.approved));
      const receipt = await readApproval(buyer, peer, price, line.id, t.signal);
      assert.equal(receipt.status, 200);
      const frame = await asMap(receipt);
      assert.equal(frame.lineId, line.id);
      const verified = approvalFor(frame, price, price.maxOutputTokens);
      assert.equal(verified.input, line.counts.input);
      assert.equal(verified.output, line.counts.output);
      assert.equal(verified.cachedInputTokens, line.counts.cachedInputTokens);
      assert.equal(verified.costMicros, line.cost);
      assert.equal(verified.approvedAtomic, approved);
    }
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
    const settled = await peer.settle();
    const approved = lines.reduce((sum, line) => sum + line.approved, 0n);
    assert.equal(settled.chargedAtomic, String(approved));
    assert.equal(settled.refundedAtomic, String(1000000n - approved));
    t.diagnostic(
      JSON.stringify({
        spending: lines.reduce((sum, line) => sum + line.cost, 0),
        approved: settled.chargedAtomic,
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
  },
);
