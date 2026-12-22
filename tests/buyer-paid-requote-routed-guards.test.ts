import assert from 'node:assert/strict';
import test from 'node:test';

import {
  guardConfirmedListing,
  type ListingGuard,
} from '@gyblos/buyer/confirmed-listing';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import type { ConfirmedListing } from '@gyblos/buyer/selection-config';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { refusals } from '@gyblos/buyer/session-retirement';
import { ExpiredFundedQuoteError } from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerRouteSelection } from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { TELEMETRY_EVENTS } from '@gyblos/protocol/telemetry';

import { localTelemetry } from './support/local-telemetry';
import { WAIT_MS } from './support/renewal-rig';
import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

void test('routePorts: a re-quote whose maxAtomic rises above the first quote is refused as a price change when the seller answer passes its policy check', async (t) => {
  const setup = await routeSetup(t, {
    maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
  });
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const executed: string[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      executed.push(quote.offer.requestId);
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('the re-quoted attempt must not run');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
      { sellerPolicy: false },
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.PRICE_CHANGED,
  );
  assert.deepEqual(executed, [first.offer.requestId]);
});

void test('routePorts: a re-quote whose maxAtomic rises is refused by the seller policy, so the request ends as expired and nothing is sent', async (t) => {
  const setup = await routeSetup(t, {
    maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
  });
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const executed: string[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      executed.push(quote.offer.requestId);
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    ExpiredFundedQuoteError,
  );
  assert.deepEqual(executed, [first.offer.requestId]);
});

void test('routePorts: a wallet shortfall on the re-quote is not rerouted to another usable seller', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId, request } = setup;
  const other = 'seller-b';
  const shortfall = {
    required_atomic: '2',
    balance_atomic: '1',
    network: first.offer.network,
    mint: first.offer.mint,
    deposit_address: 'test-deposit-address',
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const sent: string[] = [];
  const routes: BuyerRouteSelection[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async (quote) => {
      if (quote.offer.requestId === second.offer.requestId)
        throw new InsufficientWalletBalanceError(shortfall);
    },
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      sent.push(quote.offer.requestId);
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('no other quote may be sent');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const base = portsFor(
    setup,
    manager,
    { selection: request.selection, maxTokens: 10, dispatch },
    state,
    [],
  );
  const ports = refusals(state, {}, async () => [other]).route({
    ...base,
    select: async (_excluded, _signal, route) => {
      routes.push(route);
      return {
        nodeId: route.pinnedNodeId === other ? other : nodeId,
        quote: first,
      };
    },
  });
  const signal = new AbortController().signal;
  const winner = await ports.select(new Set(), signal, {
    priceCeilings: request.priceCeilings,
  });
  await assert.rejects(
    ports.paid(winner, signal, () => {}),
    (failure: unknown) =>
      failure instanceof InsufficientWalletBalanceError &&
      failure.shortfall === shortfall,
  );
  assert.deepEqual(sent, [first.offer.requestId]);
  assert.ok(routes.every((route) => route.pinnedNodeId !== other));
});

for (const unlisted of [false, true])
  void test(`routePorts: a price re-read that fails after a refused re-quote records one unserved request, not two${unlisted ? ', while another seller is unlisted' : ''}`, async (t) => {
    const renewal = listingRenewal(WAIT_MS);
    if (unlisted) renewal.reading().unlisted();
    const setup = await routeSetup(t, {
      maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
      prices: {
        inputAtomicPerMtok: '1000000000',
        outputAtomicPerMtok: '1000000000',
      },
    });
    const { first, nodeId } = setup;
    const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
    const state: SessionState = { selections: new Map(), sending: new Map() };
    const telemetry = localTelemetry();
    const manager: RoutedPorts['manager'] = {
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async (): Promise<never> => {
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      },
      unresolved: async () => false,
      pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
      retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
    };
    await assert.rejects(
      portsFor(
        setup,
        manager,
        { selection: setup.request.selection, maxTokens: 10, dispatch },
        state,
        [],
        { telemetry: telemetry.sink, rereadFails: true, renewal },
      ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
      ExpiredFundedQuoteError,
    );
    assert.equal(
      telemetry.events.filter(
        (event) => event.type === TELEMETRY_EVENTS.UNSERVED,
      ).length,
      1,
    );
  });

void test('routePorts: a pinned re-quote whose price rose past the approved budget is refused as a price change, and nothing is sent', async (t) => {
  const setup = await routeSetup(t, {
    maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
    prices: {
      inputAtomicPerMtok: '1000000000',
      outputAtomicPerMtok: '1000000000',
    },
  });
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const executed: string[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      executed.push(quote.offer.requestId);
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.PRICE_CHANGED,
  );
  assert.deepEqual(executed, [first.offer.requestId]);
});

void test('routePorts: a refused price re-read records nothing in the confirmed-listing store', async (t) => {
  const setup = await routeSetup(t, {
    maxAtomic: PUBLIC_RECORD_LIMITS.maxAtomic,
    prices: {
      inputAtomicPerMtok: '1000000000',
      outputAtomicPerMtok: '1000000000',
    },
  });
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const recorded: ConfirmedListing[] = [];
  const listingGuard: ListingGuard = {
    accept: false,
    pinned: false,
    read: async () => [
      {
        nodeId,
        modelId: first.offer.selection.modelId,
        owner: first.offer.owner,
        ...first.offer.prices,
      },
    ],
    record: async (listing) => {
      recorded.push(listing);
    },
    held: new Map(),
  };
  await guardConfirmedListing(listingGuard, { nodeId, quote: first });
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (): Promise<never> => {
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
      { listingGuard },
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.PRICE_CHANGED,
  );
  assert.deepEqual(recorded, []);
});
