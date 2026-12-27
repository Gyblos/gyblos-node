import assert from 'node:assert/strict';
import test from 'node:test';

import type { ListingGuard } from '@gyblos/buyer/confirmed-listing';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { SessionContextOverflow } from '@gyblos/core/session-input';
import { UnsentSessionPreflightError } from '@gyblos/node/batch-buyer';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { portsFor, routeSetup } from './support/requote-routed';

function storedPriceGuard(
  stored: ConfirmedListing[],
  recorded: ConfirmedListing[],
): ListingGuard {
  return {
    accept: false,
    pinned: false,
    read: async () => stored,
    record: async (listing) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
}

const IDLE = { blocker: null, channelRemainingAtomic: null };

void test('paid Auto skips a seller whose price rise it cannot afford and buys from the next seller', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first, second } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async (quote) => {
        if (quote === first)
          throw new UnsentSessionPreflightError(
            PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
          );
      },
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    [],
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [
        { nodeId: first.offer.nodeId, quote: first },
        { nodeId: second.offer.nodeId, quote: second },
      ],
    },
  );
  const winner = await ports.select(new Set(), new AbortController().signal, {
    priceCeilings: setup.request.priceCeilings,
  });
  assert.equal(winner.nodeId, second.offer.nodeId);
  assert.deepEqual(
    recorded.map((listing) => listing.nodeId),
    [second.offer.nodeId],
  );
});

void test('paid Auto skips a seller whose quote cannot serve the input and buys from the next seller', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first, second } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async (quote) => {
        if (quote === first)
          throw new UnsentSessionPreflightError(
            PAID_EXECUTION_CODES.UNSUPPORTED,
          );
      },
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    [],
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [
        { nodeId: first.offer.nodeId, quote: first },
        { nodeId: second.offer.nodeId, quote: second },
      ],
    },
  );
  const winner = await ports.select(new Set(), new AbortController().signal, {
    priceCeilings: setup.request.priceCeilings,
  });
  assert.equal(winner.nodeId, second.offer.nodeId);
  assert.deepEqual(
    recorded.map((listing) => listing.nodeId),
    [second.offer.nodeId],
  );
});

void test('paid Auto still refuses a price rise it can afford and asks no other seller', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first, second } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    routes,
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [
        { nodeId: first.offer.nodeId, quote: first },
        { nodeId: second.offer.nodeId, quote: second },
      ],
    },
  );
  await assert.rejects(
    ports.select(new Set(), new AbortController().signal, {
      priceCeilings: setup.request.priceCeilings,
    }),
    { code: SESSION_CODES.PRICE_CHANGED },
  );
  assert.equal(routes.length, 1);
  assert.deepEqual(recorded, []);
});

void test('paid Auto reports a context limit, not a price change, when the only rising seller fails just the context check', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async (quote) => {
        if (quote === first) throw new SessionContextOverflow();
      },
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    [],
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [{ nodeId: first.offer.nodeId, quote: first }],
    },
  );
  await assert.rejects(
    ports.select(new Set(), new AbortController().signal, {
      priceCeilings: setup.request.priceCeilings,
    }),
    SessionContextOverflow,
  );
  assert.deepEqual(recorded, []);
});

void test('paid Auto reports a later seller context limit, not an earlier seller price rise it cannot afford', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first, second } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async (quote) => {
        if (quote === first)
          throw new UnsentSessionPreflightError(
            PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
          );
        if (quote === second) throw new SessionContextOverflow();
      },
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    [],
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [
        { nodeId: first.offer.nodeId, quote: first },
        { nodeId: second.offer.nodeId, quote: second },
      ],
    },
  );
  await assert.rejects(
    ports.select(new Set(), new AbortController().signal, {
      priceCeilings: setup.request.priceCeilings,
    }),
    SessionContextOverflow,
  );
  assert.deepEqual(recorded, []);
});

void test('paid Auto refuses a price rise it cannot afford as a price change when no other seller is left', async (t) => {
  const setup = await routeSetup(t, { nodeId: 'b'.repeat(64) });
  const { first } = setup;
  assert.ok(BigInt(first.offer.prices.inputAtomicPerMtok) > 1n);
  const stored: ConfirmedListing = {
    owner: first.offer.owner,
    nodeId: first.offer.nodeId,
    modelId: first.offer.selection.modelId,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '1',
  };
  const recorded: ConfirmedListing[] = [];
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const ports = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async (quote) => {
        if (quote === first)
          throw new UnsentSessionPreflightError(
            PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
          );
      },
      checkChannel: async () => {},
      execute: async () => {
        throw new Error('the paid path is not used');
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    { selection: setup.request.selection, maxTokens: 10, dispatch },
    state,
    [],
    {
      listingGuard: storedPriceGuard([stored], recorded),
      sellers: [{ nodeId: first.offer.nodeId, quote: first }],
    },
  );
  await assert.rejects(
    ports.select(new Set(), new AbortController().signal, {
      priceCeilings: setup.request.priceCeilings,
    }),
    { code: SESSION_CODES.PRICE_CHANGED },
  );
  assert.deepEqual(recorded, []);
});
