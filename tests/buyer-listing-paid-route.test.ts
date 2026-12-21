import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  type ListingGuard,
} from '@gyblos/buyer/confirmed-listing';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { sessionApproval } from '@gyblos/node/session-accounting';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { portsFor, routeSetup } from './support/requote-routed';

const DONE: ChatResult = {
  text: 'done',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};

function guardWith(
  stored: ConfirmedListing,
  recorded: ConfirmedListing[],
): ListingGuard {
  return {
    accept: true,
    pinned: true,
    read: async () => [stored],
    record: async (listing) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
}

void test('a paid question the seller answers stores its accepted price, and a question that fails stores nothing', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const live: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: first.offer.prices.inputAtomicPerMtok,
    outputAtomicPerMtok: first.offer.prices.outputAtomicPerMtok,
  };
  assert.notEqual(live.inputAtomicPerMtok, '0');
  const answered: ConfirmedListing[] = [];
  const answeredGuard = guardWith(
    { ...live, inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    answered,
  );
  await guardConfirmedListing(answeredGuard, { nodeId, quote: first });
  assert.deepEqual(answered, []);
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const model = { selection: setup.request.selection, maxTokens: 10, dispatch };
  const sent = await portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async () => ({
        value: DONE,
        approval: sessionApproval({
          approvedAtomic: '0',
          cumulativeAtomic: '0',
          depositAtomic: '10000',
        }),
      }),
      pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
      retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
    },
    model,
    state,
    [],
    { listingGuard: answeredGuard },
  ).paid({ nodeId, quote: first }, new AbortController().signal, () => {});
  assert.equal(sent?.text, 'done');
  assert.deepEqual(answered, [live]);

  const failed: ConfirmedListing[] = [];
  const failedGuard = guardWith(
    { ...live, inputAtomicPerMtok: '1', outputAtomicPerMtok: '1' },
    failed,
  );
  await guardConfirmedListing(failedGuard, { nodeId, quote: first });
  await assert.rejects(
    portsFor(
      setup,
      {
        unresolved: async () => false,
        preflight: async () => {},
        checkChannel: async () => {},
        execute: async () => {
          throw new Error('seller went away');
        },
        pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
        retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
      },
      model,
      { selections: new Map(), sending: new Map() },
      [],
      { listingGuard: failedGuard },
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
  );
  assert.deepEqual(failed, []);
});

void test('the paid send refuses a concurrent confirmed price increase during the channel check', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId,
    modelId: first.offer.selection.modelId,
    ...first.offer.prices,
  };
  let current = stored;
  const guard = guardWith(stored, []);
  guard.accept = false;
  guard.read = async () => [current];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  let sends = 0;
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {
        current = {
          ...stored,
          outputAtomicPerMtok: String(BigInt(stored.outputAtomicPerMtok) + 1n),
        };
      },
      execute: async () => {
        sends++;
        throw new Error('stale approval sent');
      },
      pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
      retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
    },
    { selection: setup.request.selection, maxTokens: 10 },
    state,
    [],
    { listingGuard: guard, sellers: [{ nodeId, quote: first }] },
  );
  const signal = new AbortController().signal;
  const winner = await ports.select(new Set(), signal, {
    priceCeilings: setup.request.priceCeilings,
  });
  await assert.rejects(
    ports.paid(winner, signal, () => {}),
    { code: SESSION_CODES.PRICE_CHANGED },
  );
  assert.equal(sends, 0);
  assert.equal(state.selections.size, 0);
  assert.equal(state.sending.size, 0);
});

void test('a guarded paid send without a matching selection cannot spend', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const guard = guardWith(
    {
      owner: first.offer.owner,
      nodeId,
      modelId: first.offer.selection.modelId,
      ...first.offer.prices,
    },
    [],
  );
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async () => assert.fail('missing price authorization'),
      pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
      retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
    },
    { selection: setup.request.selection, maxTokens: 10 },
    { selections: new Map(), sending: new Map() },
    [],
    { listingGuard: guard },
  );
  await assert.rejects(
    ports.paid(
      { nodeId, quote: first },
      new AbortController().signal,
      () => {},
    ),
    { code: SESSION_CODES.UNVERIFIED },
  );
});
