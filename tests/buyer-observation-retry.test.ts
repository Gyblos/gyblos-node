import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Base64EncodedWireTransaction } from '@solana/kit';

import { TIMEOUTS } from '@gyblos/config';
import {
  BUYER_RPC_READ_DIAGNOSTICS,
  createBuyerObservationRpc,
  createBuyerRecoveryRpc,
  type ObservationFailure,
} from '@gyblos/payments-upto';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
} from '@gyblos/payments-upto/batch-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import { PaymentError } from '@gyblos/protocol/payment';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { settlementHistory } from './support/settlement-observation';

const RPC_URL = 'https://synthetic.invalid/?key=private';
const { codes } = BUYER_RPC_READ_DIAGNOSTICS;
const MIN_CONTEXT_SLOT = -32016;
const NODE_UNHEALTHY = -32005;
const INTERNAL_ERROR = -32603;
const RATE_LIMIT_CALLS = 4;
const INVALID_PARAMS = -32602;

type Answer = (init: RequestInit) => Response | Promise<Response>;
const idOf = (init: RequestInit): unknown => JSON.parse(String(init.body)).id;
const answered: Answer = (init) =>
  Response.json({ jsonrpc: '2.0', id: idOf(init), result: 'genesis' });
const refused =
  (code: number): Answer =>
  (init) =>
    Response.json({
      jsonrpc: '2.0',
      id: idOf(init),
      error: { code, message: 'private provider text' },
    });
const unreachable: Answer = () => {
  throw new TypeError('private network text');
};
const status =
  (code: number): Answer =>
  () =>
    new Response('private body', { status: code });
const cut: Answer = () =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError('private cut text'));
      },
    }),
  );

function scripted(
  answers: Answer[],
  now?: () => number,
  observe?: (failure: ObservationFailure) => void,
) {
  const bodies: string[] = [];
  const failures: ObservationFailure[] = [];
  const rpc = createBuyerObservationRpc(
    RPC_URL,
    async (_url, init) => {
      bodies.push(String(init.body));
      return (answers[bodies.length - 1] ?? answers.at(-1)!)(init);
    },
    now,
    observe ?? ((failure) => failures.push(failure)),
  );
  return { rpc, bodies, failures };
}

for (const [name, answer] of [
  ['a lost connection', unreachable],
  ['an answer cut halfway', cut],
  ['a server error', status(503)],
  ['a node behind the requested slot', refused(MIN_CONTEXT_SLOT)],
  ['an unhealthy node', refused(NODE_UNHEALTHY)],
  ['an internal error of the node', refused(INTERNAL_ERROR)],
] as const)
  void test(`one read that fails for ${name} is asked again and records nothing`, async () => {
    const { rpc, bodies, failures } = scripted([answer, answered]);
    assert.equal(await rpc.getGenesisHash().send(), 'genesis');
    assert.deepEqual(bodies, [bodies[0], bodies[0]]);
    assert.deepEqual(failures, []);
  });

for (const [name, answer, calls, code] of [
  ['a lost connection', unreachable, 3, codes.UNREACHABLE],
  ['a server error', status(503), 3, codes.REFUSED],
  ['a node that stays behind', refused(MIN_CONTEXT_SLOT), 3, codes.RPC_ERROR],
  ['a refused request', status(403), 1, codes.REFUSED],
  ['wrong parameters', refused(INVALID_PARAMS), 1, codes.RPC_ERROR],
  ['a malformed answer', () => new Response('{'), 1, codes.INVALID],
] as const)
  void test(`a read that keeps failing for ${name} makes ${calls} calls and reports its method and reason once`, async () => {
    const { rpc, bodies, failures } = scripted([answer]);
    await assert.rejects(
      rpc.getGenesisHash().send(),
      (error: unknown) =>
        error instanceof Error && !/private|synthetic/.test(error.message),
    );
    assert.equal(bodies.length, calls);
    assert.deepEqual(failures, [{ method: 'getGenesisHash', code }]);
  });

void test('a cancelled read stops waiting, is not asked again and reports nothing', async () => {
  const { rpc, bodies, failures } = scripted([unreachable]);
  const caller = new AbortController();
  const read = rpc.getGenesisHash().send({ abortSignal: caller.signal });
  setTimeout(() => caller.abort(), 20);
  await assert.rejects(read);
  assert.equal(bodies.length, 1);
  assert.deepEqual(failures, []);
});

void test('a read that runs out of time reports a timeout', async () => {
  const { rpc, failures } = scripted([() => new Promise<Response>(() => {})]);
  await assert.rejects(
    rpc.getGenesisHash().send({ abortSignal: AbortSignal.timeout(20) }),
  );
  assert.deepEqual(failures, [
    { method: 'getGenesisHash', code: codes.TIMEOUT },
  ]);
});

void test('a rate limit that lasts keeps its own number of calls', async () => {
  const limited: Answer = () =>
    new Response(null, { status: 429, headers: { 'retry-after': '0' } });
  const { rpc, bodies, failures } = scripted([limited]);
  await assert.rejects(rpc.getGenesisHash().send());
  assert.equal(bodies.length, RATE_LIMIT_CALLS);
  assert.deepEqual(failures, [
    { method: 'getGenesisHash', code: codes.REFUSED },
  ]);
});

void test('all the attempts of a read share one time limit', async () => {
  let clock = 0;
  const late: Answer = (init) => {
    clock += TIMEOUTS.rpc;
    return unreachable(init);
  };
  const { rpc, bodies, failures } = scripted([late, answered], () => clock);
  await assert.rejects(rpc.getGenesisHash().send());
  assert.equal(bodies.length, 1);
  assert.deepEqual(failures, [
    { method: 'getGenesisHash', code: codes.TIMEOUT },
  ]);
});

void test('a repeated read keeps the abort signal of its first attempt', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const { rpc, bodies } = scripted([unreachable, answered]);
  await rpc.getGenesisHash().send();
  assert.equal(bodies.length, 2);
  assert.equal(timeout.mock.callCount(), 1);
});

void test('an observer that throws never changes the failure of a read', async () => {
  const { rpc } = scripted([status(403)], undefined, () => {
    throw new Error('synthetic observer');
  });
  await assert.rejects(rpc.getGenesisHash().send(), {
    name: 'PaymentError',
    code: PAYMENT_ERROR_CODES.UNAVAILABLE,
  });
});

void test('a read refused before it is sent exposes only the payment error', async () => {
  const { rpc, bodies } = scripted([answered], () => Number.NaN);
  await assert.rejects(rpc.getGenesisHash().send(), (error: unknown) => {
    assert.ok(error instanceof PaymentError);
    assert.equal(error.code, PAYMENT_ERROR_CODES.UNAVAILABLE);
    assert.ok(!('reason' in error));
    return true;
  });
  assert.equal(bodies.length, 0);
});

for (const [name, answer] of [
  ['a lost connection', unreachable],
  ['a server error', status(503)],
  ['an unhealthy node', refused(NODE_UNHEALTHY)],
] as const)
  void test(`a transaction whose send fails for ${name} is not sent again by the read retry`, async (t) => {
    let calls = 0;
    t.mock.method(
      globalThis,
      'fetch',
      async (_url: string, init: RequestInit) => {
        calls++;
        return answer(init);
      },
    );
    await assert.rejects(
      createBuyerRecoveryRpc(RPC_URL)
        .sendTransaction('AA==' as Base64EncodedWireTransaction, {
          encoding: 'base64',
        })
        .send(),
    );
    assert.equal(calls, 1);
  });

async function returnedOpening(failing: Answer, times: number) {
  const rig = await sessionRig();
  await rig.open();
  const { paths, payer } = rig.buyerOptions;
  const settlement = await rig.seller().close();
  await rig.buyer.reconcile(rig.sellerOptions.observe);
  await rig.dispose();
  const history = await settlementHistory(paths, settlement);
  assert.ok(history);
  let left = times;
  const failures: ObservationFailure[] = [];
  const rpc = createBuyerObservationRpc(
    RPC_URL,
    async (url, init) => {
      const { method } = JSON.parse(String(init.body));
      return method === 'getTransaction' && left > 0 && left--
        ? failing(init)
        : history.fetcher(url, init);
    },
    undefined,
    (failure) => failures.push(failure),
  );
  const backend = openBatchBuyerBackend({
    paths,
    payer,
    rpc,
    rpcUrl: RPC_URL,
    now: rig.now,
  });
  const renew = backend.renew?.(
    settlement.channelId,
    { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    false,
    false,
    true,
  );
  return { paths, renew, failures, settlement, unused: () => left };
}

void test('a returned deposit is replaced when one read of its proof fails once', async () => {
  const { paths, renew, unused } = await returnedOpening(
    refused(MIN_CONTEXT_SLOT),
    1,
  );
  await renew;
  assert.equal(unused(), 0);
  assert.equal((await inspectBatchSession(paths))?.snapshot.channelId, '');
});

void test('a returned deposit whose proof cannot be read is not replaced, and the failed read is named', async () => {
  const { paths, renew, failures, settlement } = await returnedOpening(
    unreachable,
    Infinity,
  );
  await assert.rejects(renew!, { code: SESSION_CODES.UNAVAILABLE });
  assert.equal(
    (await inspectBatchSession(paths))?.snapshot.channelId,
    settlement.channelId,
  );
  assert.ok(failures.length > 0);
  for (const failure of failures)
    assert.deepEqual(failure, {
      method: 'getTransaction',
      code: codes.UNREACHABLE,
    });
});
