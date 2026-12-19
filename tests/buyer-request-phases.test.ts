import assert from 'node:assert/strict';
import test from 'node:test';

import { raceControlOffers } from '@gyblos/buyer/offer-race';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import {
  markRequestDispatch,
  relayTimingLabel,
  timedRpcFetch,
} from '@gyblos/node/request-timing';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { DiagnosticStepCode } from '@gyblos/runtime/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';
import {
  createRequestTimer,
  runWithRequestTimer,
  type RequestTimer,
} from '@gyblos/runtime/request-timing';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';

const quote = { offer: {}, signature: '' } as SignedOfferV2;

function sealedTiming(
  timer: RequestTimer,
  code: DiagnosticStepCode,
): DiagnosticTiming {
  const timing = timer.seal(code);
  assert.ok(timing);
  return timing;
}

function candidate(nodeId: string): SellerCandidate {
  return {
    nodeId,
    owner: nodeId,
    listing: {} as SellerCandidate['listing'],
    reasoning: REASONING_LEVELS.LOW,
    downgrade: false,
    exploration: false,
    sticky: false,
    free: true,
    openChannel: false,
  };
}

function manualClock() {
  const clock = { now: 0 };
  return { clock, read: () => clock.now };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

void test('the quote race records each candidate in order and the winner, failed candidates included', async () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  const refused = deferred<SignedOfferV2>();
  const exact = deferred<SignedOfferV2>();
  const race = runWithRequestTimer(timer, () =>
    raceControlOffers(
      [candidate('refused'), candidate('exact')],
      (item) => (item.nodeId === 'refused' ? refused.promise : exact.promise),
      { windowMs: 1000 },
    ),
  );
  await settle();
  clock.now = 3;
  refused.reject(new Error('refused'));
  await settle();
  clock.now = 6;
  exact.resolve(quote);
  const winner = await race;
  assert.equal(winner?.candidate.nodeId, 'exact');
  const steps = sealedTiming(timer, 'STEP_OK').steps;
  assert.deepEqual(
    steps
      .slice(0, 3)
      .map((step) => [step.phase, step.index, step.code, step.durationMs]),
    [
      ['quote', 1, 'STEP_FAILED', 3],
      ['quote', 2, 'STEP_OK', 6],
      ['quote-winner', undefined, 'STEP_OK', 6],
    ],
  );
});

void test('a race that closes without a winner records the winner step as failed', async () => {
  const { read } = manualClock();
  const timer = createRequestTimer(read);
  const winner = await runWithRequestTimer(timer, () =>
    raceControlOffers(
      [candidate('silent')],
      (_item, signal) =>
        new Promise<SignedOfferV2>((_resolve, reject) =>
          signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          ),
        ),
      { windowMs: 5 },
    ),
  );
  assert.equal(winner, undefined);
  const steps = sealedTiming(timer, 'STEP_OK').steps;
  assert.deepEqual(
    steps.slice(0, 2).map((step) => [step.phase, step.code]),
    [
      ['quote', 'STEP_ABORTED'],
      ['quote-winner', 'STEP_FAILED'],
    ],
  );
});

void test('the relay label is closed: the configured relays by position, anything else as other', () => {
  assert.equal(relayTimingLabel('https://na1.relay.gyblos.com/'), 'na1');
  assert.equal(relayTimingLabel('https://na2.relay.gyblos.tech'), 'na2');
  assert.equal(
    relayTimingLabel('https://relay.example.invalid/path?x=1'),
    'other',
  );
  assert.equal(relayTimingLabel('not a url'), 'other');
  assert.equal(relayTimingLabel(null), 'other');
});

void test('a relayed dispatch records the relay label, a direct dispatch records none', () => {
  const relayed = createRequestTimer(() => 0);
  runWithRequestTimer(relayed, () =>
    markRequestDispatch({
      route: TRANSPORT_ROUTES.RELAY,
      relayUrl: 'https://na2.relay.gyblos.tech/',
    }),
  );
  assert.deepEqual(
    {
      transport: sealedTiming(relayed, 'STEP_OK').transport,
      relay: sealedTiming(relayed, 'STEP_OK').relay,
    },
    { transport: TRANSPORT_ROUTES.RELAY, relay: 'na2' },
  );
  const direct = createRequestTimer(() => 0);
  runWithRequestTimer(direct, () =>
    markRequestDispatch({
      route: TRANSPORT_ROUTES.DIRECT,
      relayUrl: 'https://na1.relay.gyblos.com/',
    }),
  );
  const sealed = sealedTiming(direct, 'STEP_OK');
  assert.equal(sealed.transport, TRANSPORT_ROUTES.DIRECT);
  assert.equal(sealed.relay, undefined);
});

void test('RPC reads through the timed fetcher tally one count and their total time, failures included', async () => {
  const { clock, read } = manualClock();
  const timer = createRequestTimer(read);
  const fetcher = timedRpcFetch(async (_url, init) => {
    if (init?.body === 'fail') throw new Error('synthetic read failure');
    clock.now += Number(init?.body ?? 0);
    return new Response('{}');
  });
  await runWithRequestTimer(timer, async () => {
    await fetcher('https://rpc.invalid/', { body: '4' } as RequestInit);
    await fetcher('https://rpc.invalid/', { body: '6' } as RequestInit);
    await assert.rejects(
      fetcher('https://rpc.invalid/', { body: 'fail' } as RequestInit),
      /synthetic read failure/,
    );
  });
  const steps = sealedTiming(timer, 'STEP_OK').steps;
  assert.deepEqual(steps[0], {
    phase: 'rpc-read',
    code: 'STEP_OK',
    durationMs: 10,
    count: 3,
  });
});

void test('the RPC fetcher outside a request is the plain fetcher', async () => {
  const response = new Response('{}');
  const fetcher = timedRpcFetch(async () => response);
  assert.equal(await fetcher('https://rpc.invalid/', {}), response);
});
