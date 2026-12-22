import assert from 'node:assert/strict';
import test from 'node:test';

import type { ListingGuard } from '@gyblos/buyer/confirmed-listing';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { SessionContextOverflow } from '@gyblos/core/session-input';
import {
  ExpiredFundedQuoteError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';

import { localTelemetry } from './support/local-telemetry';
import { refusal, WAIT_MS } from './support/renewal-rig';
import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

const LATE = 'b'.repeat(64);
const overBudget = () =>
  new UnsentSessionPreflightError(PAID_EXECUTION_CODES.BUDGET_EXHAUSTED);
const nothing = async () => ({ blocker: null, channelRemainingAtomic: null });

function buyer(
  hooks: Pick<RoutedPorts['manager'], 'preflight' | 'execute'>,
): RoutedPorts['manager'] {
  return {
    ...hooks,
    checkChannel: async () => {},
    unresolved: async () => false,
    pinned: nothing,
    retired: nothing,
  };
}

async function requoteInGap(
  t: test.TestContext,
  gapReads: number,
  renewal = listingRenewal(WAIT_MS),
  readError?: Error,
) {
  const setup = await routeSetup(t);
  const { first, nodeId, request } = setup;
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const telemetry = localTelemetry();
  const executed: string[] = [];
  const routes: { pinnedNodeId?: string }[] = [];
  const manager = buyer({
    preflight: async () => {},
    execute: async (quote): Promise<never> => {
      executed.push(quote.offer.requestId);
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('the new quote was sent');
    },
  });
  const ports = portsFor(
    setup,
    manager,
    {
      selection: request.selection,
      maxTokens: 10,
      dispatch: { paid: false, dispatched: false },
    },
    state,
    routes,
    {
      telemetry: telemetry.sink,
      renewal,
      gapReads,
      readError,
    },
  );
  const signal = new AbortController().signal;
  const error = await ports
    .paid({ nodeId, quote: first }, signal, () => {})
    .then(
      () => undefined,
      (failure: unknown) => failure,
    );
  return {
    error,
    pins: routes.map((route) => route.pinnedNodeId === nodeId),
    executed: executed.length,
    unserved: telemetry.events.filter(
      ({ type }) => type === TELEMETRY_EVENTS.UNSERVED,
    ).length,
  };
}

void test('a funded attempt whose new quote meets the gap waits once and sends the new quote to the same seller', async (t) => {
  const { error, ...seen } = await requoteInGap(t, 1);
  assert.ok(error instanceof Error);
  assert.equal(error.message, 'the new quote was sent');
  assert.deepEqual(seen, { pins: [true, true], executed: 2, unserved: 0 });
});

void test('a funded attempt whose seller stays unlisted ends as expired, sent once and counted once', async (t) => {
  const { error, ...seen } = await requoteInGap(t, 2);
  assert.ok(error instanceof ExpiredFundedQuoteError);
  assert.deepEqual(seen, { pins: [true, true], executed: 1, unserved: 1 });
});

void test('a new quote whose index read fails never reports the seller refused before the wait', async (t) => {
  const renewal = listingRenewal(WAIT_MS);
  renewal.reading().unlisted();
  const other = Object.assign(
    new UnsentSellerChoiceError(SESSION_CODES.PRICE_CHANGED, LATE),
    { cause: refusal },
  );
  assert.equal(await renewal.relist(other, new AbortController().signal), true);
  const outage = new Error('synthetic index outage');
  const { error, ...seen } = await requoteInGap(t, 0, renewal, outage);
  assert.ok(error instanceof ExpiredFundedQuoteError);
  assert.deepEqual(seen, { pins: [true], executed: 1, unserved: 1 });
});

void test('a request that already waited once does not wait again for its new quote', async (t) => {
  const renewal = listingRenewal(WAIT_MS);
  renewal.reading().unlisted();
  assert.equal(
    await renewal.relist(refusal, new AbortController().signal),
    true,
  );
  const { error, ...seen } = await requoteInGap(t, 1, renewal);
  assert.ok(error instanceof ExpiredFundedQuoteError);
  assert.deepEqual(seen, { pins: [true], executed: 1, unserved: 1 });
});

void test('a new quote for a listed seller asks once', async (t) => {
  const { error: _error, ...seen } = await requoteInGap(t, 0);
  assert.deepEqual(seen, { pins: [true], executed: 2, unserved: 0 });
});

for (const [name, failure, rose] of [
  ['does not fit the budget', overBudget, false],
  ['has too small a context', () => new SessionContextOverflow(), false],
  ['raised its price past the budget', overBudget, true],
] as const)
  void test(`Paid Auto waits for the seller in the gap when the listed one ${name}, and keeps that error if nobody appears`, async (t) => {
    const setup = await routeSetup(t);
    const { first, second, nodeId, request } = setup;
    const cheap = { inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' };
    const { modelId } = first.offer.selection;
    const listingGuard: ListingGuard = {
      accept: false,
      pinned: false,
      read: async () => [
        {
          nodeId,
          modelId,
          owner: first.offer.owner,
          ...(rose ? cheap : first.offer.prices),
        },
        {
          nodeId: LATE,
          modelId,
          owner: second.offer.owner,
          ...second.offer.prices,
        },
      ],
      record: async () => {},
      held: new Map(),
    };
    const manager = buyer({
      preflight: async (quote) => {
        if (quote.offer.requestId === first.offer.requestId) throw failure();
      },
      execute: async (): Promise<never> => {
        throw new Error('nothing is sent while selecting');
      },
    });
    const signal = new AbortController().signal;
    const ask = async (appears: boolean) => {
      const renewal = listingRenewal(WAIT_MS);
      renewal.reading().unlisted();
      const sellers = [{ nodeId, quote: first }];
      const state: SessionState = { selections: new Map(), sending: new Map() };
      const ports = portsFor(setup, manager, undefined, state, [], {
        listingGuard,
        sellers,
        renewal,
      });
      let tries = 0;
      const run = renewal.run(signal, () => {
        if (++tries === 2 && appears)
          sellers.push({ nodeId: LATE, quote: second });
        return ports.select(new Set(), signal, {
          priceCeilings: request.priceCeilings,
        });
      });
      const result = await run.catch((error: unknown) => error);
      return { result, tries };
    };
    const served = await ask(true);
    assert.equal((served.result as { nodeId?: string }).nodeId, LATE);
    assert.equal(served.tries, 2);
    const refused = await ask(false);
    assert.equal(refused.tries, 2);
    if (rose)
      assert.ok(
        refused.result instanceof UnsentSellerChoiceError &&
          refused.result.code === SESSION_CODES.PRICE_CHANGED,
      );
    else assert.equal(refused.result?.constructor, failure().constructor);
  });

void test('Paid Auto keeps the first error when the second read fails, and does not wait for an error no listing can fix', async () => {
  const signal = new AbortController().signal;
  const renewal = listingRenewal(WAIT_MS);
  renewal.reading().unlisted();
  const plain = overBudget();
  assert.equal(await renewal.relist(plain, signal), false);
  const replaced = Object.assign(overBudget(), { cause: refusal });
  assert.equal(await renewal.relist(replaced, signal), true);
  assert.throws(
    () => renewal.failed(new Error('synthetic index outage')),
    (error) => error === replaced && !(error instanceof FreeSelectionFailure),
  );
});
