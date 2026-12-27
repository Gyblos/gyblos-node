import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import type { Connection } from '@number0/iroh';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { BUYER_BUSY_POLICIES } from '@gyblos/core/constants';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { listing, renewalRig } from './support/renewal-rig';

async function limitedBuyer(
  t: TestContext,
  { limitedMs, onBusy }: { limitedMs: number; onBusy?: string },
) {
  const rig = await renewalRig(t, (run) => [listing(run)]);
  let clock = 0;
  const pauses: number[] = [];
  const { connect } = rig.endpoint;
  let asked = 0;
  rig.endpoint.connect = async (...remote) => {
    const connection = await connect(...remote);
    if (clock >= limitedMs) return connection;
    asked++;
    return {
      remoteId: () => connection.remoteId(),
      closeReason: () => `closed by peer: limit ${limitedMs - clock} (code 2)`,
      close: () => {},
      openBi: async () => {
        throw new Error('synthetic closed connection');
      },
    } as unknown as Connection;
  };
  const policy = parseBuyerRoutingPolicy(onBusy ? { onBusy } : undefined);
  const renewal = listingRenewal(
    1,
    busyWait(policy, {
      now: () => clock,
      random: () => 1,
      pause: async (ms) => {
        pauses.push(ms);
        clock += ms;
      },
    }),
  );
  const router = createBuyerRouter({
    policy,
    priceCeilings: rig.config.request.priceCeilings,
    unresolved: async () => false,
    noCandidates: noCandidateLeft,
    reference: async () => undefined,
    now: rig.run.context.now,
  });
  t.after(() => router.close());
  let paid = 0;
  let told = 0;
  const ask = () =>
    router.execute(
      {
        select: (excluded, signal, route) =>
          rig.select(renewal, { excluded, signal, route }),
        relist: (error, signal) =>
          renewal.turn(error, signal, {
            sellerBusy: (busy) => void (told += Number(busy)),
          }),
        free: async () => assert.fail('priced quote'),
        paid: async () => {
          paid++;
          return 'answered';
        },
      },
      new AbortController().signal,
    );
  return {
    rig,
    ask,
    pauses,
    asked: () => asked,
    paid: () => paid,
    told: () => told,
  };
}

for (const onBusy of [undefined, BUYER_BUSY_POLICIES.WAIT])
  void test(`a question over the seller's limit waits what is left and is answered once${onBusy ? ', also when set to wait' : ''}`, async (t) => {
    const buyer = await limitedBuyer(t, { limitedMs: 42_000, onBusy });
    assert.equal((await buyer.ask()).result, 'answered');
    assert.equal(buyer.paid(), 1);
    assert.equal(buyer.told(), 0);
    assert.ok(buyer.asked() <= 2, `${buyer.asked()} refused connections`);
    const waited = buyer.pauses.reduce((sum, ms) => sum + ms, 0);
    assert.ok(waited >= 41_000 && waited <= 43_000, `waited ${waited} ms`);
    const [row] = [...buyer.rig.stats().values()];
    assert.equal(row?.failures ?? 0, 0);
    assert.equal(row?.cooldownUntil ?? null, null);
  });

void test('a request cancelled while it waits for the limit ends as cancelled, like any other wait', async () => {
  const cancelled = new Error('synthetic cancellation');
  const stop = new AbortController();
  const wait = busyWait(parseBuyerRoutingPolicy(undefined));
  wait.limited(30_000);
  const waiting = wait.turn(new Error('synthetic limit'), stop.signal);
  stop.abort(cancelled);
  await assert.rejects(waiting, (error) => error === cancelled);
});

async function refusal(t: TestContext) {
  const buyer = await limitedBuyer(t, {
    limitedMs: 23_000,
    onBusy: BUYER_BUSY_POLICIES.REJECT,
  });
  let failure: unknown;
  await assert.rejects(buyer.ask(), (error) => {
    failure = error;
    return true;
  });
  assert.equal(buyer.rig.stats().size, 0);
  return failure;
}

void test('a buyer that does not wait says that it reached the limit, not that the seller failed', async (t) => {
  const error = await refusal(t);
  assert.ok(error instanceof FreeSelectionFailure);
  assert.equal(error.decision.code, 'SELLER_RATE_LIMITED');
});

const PHRASE =
  /^You reached this seller's limit of questions per minute\. Your question was not sent and nothing was charged\. Ask again in (\d+) s\.$/;

for (const [path, kind, stream] of [
  ['/v1/chat/completions', 'gyblos_error', false],
  ['/v1/messages', 'rate_limit_error', false],
  ['/v1/responses', 'gyblos_error', false],
  ['/v1/chat/completions', 'gyblos_error', true],
  ['/v1/messages', 'rate_limit_error', true],
  ['/v1/responses', 'gyblos_error', true],
] as const)
  void test(`${path} answers 429 with the wait and the true reason${stream ? ' to a streaming client' : ''}`, async (t) => {
    const until = Date.now() + 23_000;
    const refuse = async () => {
      throw new FreeSelectionFailure(
        { ok: false, code: 'SELLER_RATE_LIMITED', cooldownUntil: until },
        until,
      );
    };
    const server = await startFreeBuyerHttp(
      refuse,
      {
        selection: { modelId: 'synthetic', variant: null, quantization: null },
        maxTokens: 10,
      },
      {
        port: 0,
        token: OPERATOR_TOKEN,
        stream: refuse,
        classify: classifyPaidError,
      },
    );
    t.after(() => server.close());
    const response = await operatorFetch(new URL(path, server.url).href, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'synthetic',
        max_tokens: 10,
        stream,
        ...(path === '/v1/responses'
          ? { max_tokens: undefined, input: 'hi' }
          : { messages: [{ role: 'user', content: 'hi' }] }),
      }),
    });
    const { error } = await response.json();
    assert.equal(response.status, 429);
    const wait = PHRASE.exec(error.message)?.[1];
    assert.ok(wait === '22' || wait === '23', error.message);
    assert.equal(response.headers.get('retry-after'), wait);
    assert.equal(response.headers.get('x-should-retry'), null);
    assert.equal(error.code, 'SELLER_RATE_LIMITED');
    assert.equal(error.type, kind);
  });
