import assert from 'node:assert/strict';
import { test } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import { channelCost, priceFor } from '@gyblos/gateway/managed-pricing';
import { StreamMeter, usage, type Counts } from '@gyblos/gateway/usage';

import { asMap, sampleChat } from '../support/gateway';
import { chatPath } from '../support/gateway-managed';
import { within } from '../support/test-deadline';
import { managedChannelPeer } from './managed-channel-peer';
import { canary, channelWorker, type Journey } from './managed-channel-worker';

type Peer = Awaited<ReturnType<typeof managedChannelPeer>>;
type Account = Journey['pilot'];
const timeout = 90_000;

function requestId(res: Response) {
  const id = res.headers.get('x-request-id');
  assert.ok(id);
  return id;
}
async function eventFor(account: Account, id: string) {
  const { recent } = await account.summary();
  assert.ok(Array.isArray(recent));
  const events = recent.filter(record).filter((row) => row.id === id);
  assert.equal(events.length, 1);
  return events[0]!;
}
async function assertPosted(
  f: Journey,
  account: Account,
  id: string,
  keyId: string,
  counts: Counts,
  status: string,
  starting: number,
) {
  assert.ok(counts.input > 0 && counts.output > 0);
  const cost = priceFor(f.price, counts);
  const row = await eventFor(account, id);
  assert.equal(row.keyId, keyId);
  assert.equal(row.status, status);
  assert.equal(row.input, counts.input);
  assert.equal(row.output, counts.output);
  assert.equal(row.cachedInputTokens, counts.cachedInputTokens ?? null);
  assert.equal(row.costMicros, cost);
  assert.equal(row.heldMicros, 0);
  const { availableMicros, heldMicros, entries } = await account.balance();
  assert.equal(availableMicros, starting - cost);
  assert.equal(heldMicros, 0);
  assert.ok(Array.isArray(entries));
  assert.deepEqual(
    entries
      .filter(record)
      .filter((e) => e.ref === id)
      .map((e) => [e.kind, e.amountMicros]),
    [
      ['capture', cost],
      ['hold', f.ceiling],
    ],
  );
  const approved = channelCost(f.price, counts);
  assert.equal(
    f.db.raw.prepare('SELECT approved FROM managed_calls WHERE id=?').get(id)
      ?.approved,
    String(approved),
  );
  return approved;
}

async function revokeDuringStream(
  f: Journey,
  group: Account,
  replies: Response[],
) {
  const index = replies.findIndex((res) => res.ok);
  const key = group.keys[index]!;
  const winner = replies[index]!;
  const id = requestId(winner);
  const meter = new StreamMeter();
  const decoder = new TextDecoder();
  const reader = winner.body?.getReader();
  assert.ok(reader);
  const read = async () => {
    const frame = await reader.read();
    if (frame.done) return false;
    const text = decoder.decode(frame.value, { stream: true });
    assert.ok(!text.includes('gyblos_payment'));
    meter.add(text);
    return true;
  };
  while (!meter.visible) assert.equal(await read(), true);
  assert.equal(meter.done, false);
  const { availableMicros, heldMicros } = await group.balance();
  assert.equal(heldMicros, f.ceiling);
  assert.equal(availableMicros, group.initial - f.ceiling);
  assert.equal((await group.revoke(key.id)).status, 200);
  assert.equal((await f.post(key.secret, 'revoked')).status, 401);
  return {
    key: group.keys[1 - index]!,
    id,
    finish: async () => {
      while (await read()) assert.equal(meter.failed, false);
      assert.ok(meter.done && meter.tokens);
      return assertPosted(
        f,
        group,
        id,
        key.id,
        meter.tokens,
        'ok',
        group.initial,
      );
    },
  };
}

async function paidRace(f: Journey, peer: Peer) {
  const gate = peer.pauseNext(2);
  const groups = [f.pilot, f.guest];
  const calls = Promise.all(
    groups.map(({ keys }) =>
      Promise.all(
        keys.map((key) => f.post(key.secret, 'same-operation', true)),
      ),
    ),
  );
  const open = async () => {
    const responses = await calls;
    for (const pair of responses)
      assert.deepEqual(pair.map((res) => res.status).sort(), [200, 402]);
    await gate.paused;
    assert.equal(peer.snapshot().peak, 2);
    assert.ok(BigInt(peer.snapshot().reservedAtomic) > 0n);
    assert.equal(peer.snapshot().approvals, 0);
    return Promise.all(
      groups.map((group, i) => revokeDuringStream(f, group, responses[i]!)),
    );
  };
  const streams = await within(open(), timeout).finally(() => gate.release());
  assert.equal(new Set(streams.map((s) => s.id)).size, 2);
  const charges = await within(
    Promise.all(streams.map((s) => s.finish())),
    timeout,
  );
  const state = peer.snapshot();
  assert.equal(state.generations, 2);
  assert.equal(state.approvals, 2);
  assert.equal(state.reservedAtomic, '0');
  assert.equal(BigInt(state.cumulativeAtomic), charges[0]! + charges[1]!);
  return { pilot: streams[0]!, guest: streams[1]! };
}

async function recover(f: Journey, peer: Peer, key: Account['keys'][number]) {
  const { availableMicros } = await f.guest.balance();
  assert.ok(
    typeof availableMicros === 'number' && availableMicros >= f.ceiling,
  );
  const ask = () => f.post(key.secret, 'delivery-lost');
  f.link.loseNext();
  const result = await ask();
  assert.equal(result.status, 502);
  assert.equal(f.link.lost(), true);
  const id = requestId(result);
  const failure = await result.text();
  assert.equal((await f.guest.balance()).heldMicros, f.ceiling);
  const before = peer.snapshot();
  assert.equal(before.approvals, 3);
  await peer.restart();
  const read = async () => {
    const response = await f.link.read(id);
    assert.equal(response.status, 200);
    const receipt = await asMap(response);
    assert.equal(receipt.lineId, id);
    assert.equal(receipt.seller, peer.seller);
    return receipt;
  };
  const receipt = await read();
  const counts = usage(receipt);
  assert.ok(counts);
  const start = f.link.methods.length;
  f.db.raw
    .prepare('UPDATE managed_calls SET review=0, checked=NULL WHERE id=?')
    .run(id);
  await Promise.all([f.recheck(), f.recheck()]);
  await f.recheck();
  assert.deepEqual(f.link.methods.slice(start), ['GET']);
  assert.deepEqual(await read(), receipt);
  const retry = await ask();
  assert.equal(retry.status, 409);
  assert.equal(requestId(retry), id);
  await assertPosted(f, f.guest, id, key.id, counts, 'error', availableMicros);
  assert.deepEqual(peer.snapshot(), before);
  return { id, failure, receipt };
}

async function otherRoutes(f: Journey, key: Account['keys'][number]) {
  const { pilot, guest } = f;
  const before = [await pilot.balance(), await guest.balance()];
  const declined = await f.post(key.secret, 'insufficient');
  assert.equal(declined.status, 402);
  assert.equal(
    (await f.request(chatPath, sampleChat, '', key.secret)).status,
    200,
  );
  assert.equal(f.calls.filter((cmd) => cmd === 'chat').length, 1);
  const connection = await f.request(
    '/api/console/connections',
    { provider: 'openai', model: 'local-fixture', secret: f.provider },
    pilot.cookie,
  );
  assert.equal(connection.status, 200);
  const external = (operation: string) =>
    f.app.request(
      f.env.API_ORIGIN + chatPath,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer ' + key.secret,
          'Idempotency-Key': operation,
        },
        body: JSON.stringify({
          model: 'openai/local-fixture',
          messages: [
            { role: 'user', content: 'prompt-' + canary },
            { role: 'tool', tool_call_id: 'test', content: 'tool-' + canary },
          ],
          tools: [
            {
              type: 'function',
              function: { name: 'fixture', description: 'schema-' + canary },
            },
          ],
        }),
      },
      f.env,
    );
  const responses = await Promise.all([external(canary), external(canary)]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const id = requestId(responses[0]!);
  assert.equal(requestId(responses[1]!), id);
  assert.equal(f.upstream(), 1);
  const event = await eventFor(pilot, id);
  assert.equal(event.cachedInputTokens, null);
  assert.equal(event.input, 11);
  const error = await external('fail-' + canary);
  assert.equal(error.status, 502);
  assert.equal(f.upstream(), 2);
  assert.deepEqual([await pilot.balance(), await guest.balance()], before);
  return { id, failure: await error.text() };
}

void test(
  'G01–G04 one concurrent native channel isolates paid keys and recovers a lost terminal alongside BYOK and free traffic',
  { timeout: 360_000 },
  async (t) => {
    const peer = await managedChannelPeer(t);
    const f = await channelWorker(t, peer);
    const diagnostics: string[] = [];
    t.mock.method(process.stderr, 'write', (value: unknown) => {
      if (typeof value === 'string') diagnostics.push(value);
      return true;
    });
    const { pilot, guest } = await paidRace(f, peer);
    const channel = peer.snapshot().channelId;
    const byok = await otherRoutes(f, pilot.key);
    assert.equal(peer.snapshot().generations, 2);
    const recovered = await recover(f, peer, guest.key);
    const state = peer.snapshot();
    assert.equal(state.channelId, channel);
    assert.equal(state.generations, 3);
    assert.equal(state.approvals, 3);
    assert.equal(state.reservedAtomic, '0');
    assert.equal(f.link.methods.filter((op) => op === 'POST').length, 3);
    const owner = JSON.stringify(await f.pilot.summary());
    const neighbor = JSON.stringify(await f.guest.summary());
    for (const value of [
      guest.id,
      recovered.id,
      ...f.guest.keys.map((k) => k.id),
    ])
      assert.ok(!owner.includes(value));
    for (const value of [pilot.id, byok.id, ...f.pilot.keys.map((k) => k.id)])
      assert.ok(!neighbor.includes(value));
    const tables = [
      'requests',
      'managed_calls',
      'credit_ledger',
      'connections',
      'apikey',
      'key_policy',
    ].map((name) => f.db.raw.prepare('SELECT * FROM ' + name).all());
    assert.ok(diagnostics.some((value) => value.includes('GATEWAY_FAILURE')));
    const activity = JSON.stringify([
      owner,
      neighbor,
      tables,
      byok.failure,
      recovered.failure,
      recovered.receipt,
      diagnostics,
    ]);
    for (const value of [
      canary,
      f.token,
      peer.key,
      f.provider,
      'result-canary',
      ...[...f.pilot.keys, ...f.guest.keys].map((k) => k.secret),
    ])
      assert.ok(!activity.includes(value));
    const settlement = await peer.settle();
    assert.equal(settlement.chargedAtomic, state.cumulativeAtomic);
    t.diagnostic(
      JSON.stringify({
        generations: state.generations,
        approvals: state.approvals,
        remainingHolds: state.reservedAtomic,
        charged: state.cumulativeAtomic,
        refunded: settlement.refundedAtomic,
      }),
    );
    assert.ok(
      settlement.refundedAtomic && BigInt(settlement.refundedAtomic) > 0n,
    );
  },
);
