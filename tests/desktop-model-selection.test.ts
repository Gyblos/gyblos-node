import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  deriveDesktopModels,
  resolveAutoNoticeAction,
  resolveAutoRefusal,
  selectModelDecision,
  shouldPersistVerifiedOnboarding,
  shouldRefreshBuyerForWallet,
} from '@gyblos/desktop/desktop-model-selection';
import { ONBOARDING_MARKER } from '@gyblos/desktop/onboarding-state';
import { PICK_ACTION, PICK_NOTICE } from '@gyblos/desktop/pick-notice';
import { MODELS, UI_DIALOG, UI_VIEW } from '@gyblos/desktop/ui-constants';
import { WALLET_STATUS } from '@gyblos/desktop/wallet';
import { CATALOG_STATE, emptyCatalog } from '@gyblos/node/catalog-model';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  attempt,
  catalog,
  empty,
  expensive,
  free,
  freePolicy,
  now,
  offers,
  paid,
  paidPolicy,
  shortRenewal,
  unfunded,
  type AutoResult,
} from './support/desktop-model-selection';
import { policy as basePolicy } from './support/desktop-paid-chat';

void test('Desktop models keep snapshot precedence, omit expired rows and place live offers after the first built-in model', () => {
  const snapshot = catalog(free, {
    ...free,
    modelId: 'expired',
    expiresAt: now,
  });
  const search = catalog({ ...free, announcements: 5 }, paid);
  const { networkModels, autoModels, chatModels } = deriveDesktopModels(
    snapshot,
    search,
    paidPolicy,
    now,
  );
  assert.deepEqual(
    networkModels.map((model) => [model.name, model.providers]),
    [
      [free.modelId, 2],
      [paid.modelId, 2],
    ],
  );
  assert.deepEqual(autoModels, [free.modelId, paid.modelId]);
  assert.deepEqual(chatModels, [
    MODELS[0],
    ...networkModels,
    ...MODELS.slice(1),
  ]);
  for (const policy of [freePolicy, { ...paidPolicy, maxAtomic: '0' }]) {
    assert.deepEqual(
      deriveDesktopModels(snapshot, search, policy, now).autoModels,
      [free.modelId],
    );
  }
  assert.deepEqual(
    deriveDesktopModels(snapshot, search, basePolicy, now).autoModels,
    [],
  );
});

void test('empty, failed or future catalogs do not displace built-in models', () => {
  const future = { ...catalog(free), checkedAt: now + 1 };
  assert.deepEqual(
    deriveDesktopModels(future, emptyCatalog(CATALOG_STATE.ERROR), null, now),
    {
      networkModels: [],
      autoModels: [],
      chatModels: MODELS,
    },
  );
});

void test('manual free picks clear preparation even on no-op; a repeated pinned paid pick still needs confirmation', () => {
  const [nextFree, nextPaid] = offers(free, paid);
  assert.ok(nextFree && nextPaid);
  assert.deepEqual(selectModelDecision(nextFree, nextFree), {
    clearPreparation: true,
  });
  assert.deepEqual(selectModelDecision(nextPaid, nextFree), {
    clearPreparation: true,
    selection: { model: nextFree, toast: free.modelId + ' selected' },
  });
  assert.deepEqual(selectModelDecision(nextFree, nextPaid), {
    clearPreparation: false,
    paidModel: nextPaid,
  });
  assert.deepEqual(selectModelDecision(nextPaid, nextPaid), {
    clearPreparation: false,
    paidModel: nextPaid,
  });
  const unpinned = { ...nextPaid, offerId: undefined };
  assert.deepEqual(selectModelDecision(unpinned, unpinned), {
    clearPreparation: false,
  });
});

void test('Auto notice actions retry, visit Billing, open Add Funds, or show sellers of the refused model', () => {
  const name = paid.modelId;
  assert.deepEqual(resolveAutoNoticeAction(PICK_ACTION.RETRY, name), {
    retry: name,
  });
  assert.deepEqual(resolveAutoNoticeAction(PICK_ACTION.BILLING, name), {
    view: UI_VIEW.PAYMENTS,
  });
  assert.deepEqual(resolveAutoNoticeAction(PICK_ACTION.FUNDS, name), {
    view: UI_VIEW.PAYMENTS,
    dialog: UI_DIALOG.ADD_FUNDS,
  });
  for (const action of [PICK_ACTION.SELLER, PICK_ACTION.ANOTHER]) {
    assert.deepEqual(resolveAutoNoticeAction(action, name), {
      view: UI_VIEW.MODELS,
      sellersOf: name,
    });
  }
});

void test('Auto does not supersede a pending attempt unless a policy route and listing both exist', async () => {
  for (const overrides of [
    { policy: null },
    { policy: basePolicy },
    { name: 'outside-policy' },
    { name: 'absent-model' },
  ]) {
    const selection = attempt(overrides);
    await selection.run();
    assert.deepEqual(selection.started, []);
    assert.deepEqual(selection.results, []);
    assert.deepEqual(selection.progress, []);
  }
});

void test('free Auto selects immediately without rechecking listings or funding', async () => {
  const [listing] = offers(free);
  assert.ok(listing);
  const selection = attempt({
    name: free.modelId,
    policy: freePolicy,
    networkModels: [listing],
    autoListings: async () => assert.fail('unexpected listing refresh'),
  });
  await selection.run();
  assert.deepEqual(selection.started, ['started']);
  assert.deepEqual(selection.progress, []);
  assert.deepEqual(selection.results, [
    {
      model: {
        id: 'auto/' + free.modelId,
        automatic: true,
        name: free.modelId,
        family: 'Auto',
        context: listing.context,
        category: listing.category,
        providers: listing.providers,
        input: 0,
        output: 0,
        free: true,
      },
      policyId: freePolicy.policyId,
      toast: free.modelId + ', Auto selected',
    },
  ]);
});

void test('paid-enabled Auto with a free offer skips funding without marking the selection free', async () => {
  const selection = attempt({
    name: free.modelId,
    networkModels: offers(free),
    autoListings: async () => assert.fail('unexpected listing refresh'),
  });
  await selection.run();
  assert.equal(selection.results.length, 1);
  const [result] = selection.results;
  assert.ok(result && 'model' in result);
  assert.equal(result.model.free, false);
});

void test('Auto with only payable offers routes to Billing if paid Auto is disabled or its limit is zero', async () => {
  for (const policy of [freePolicy, { ...paidPolicy, maxAtomic: '0' }]) {
    const selection = attempt({
      policy,
      autoListings: async () => assert.fail('unexpected listing refresh'),
    });
    await selection.run();
    assert.deepEqual(selection.results, [
      {
        view: UI_VIEW.PAYMENTS,
        toast: 'Only paid offers are listed. Enable paid Auto in Billing.',
      },
    ]);
    assert.deepEqual(selection.progress, []);
  }
});

void test('paid Auto reads only budget-fitting refreshed sellers and retains the initial display metadata', async () => {
  const reads: string[] = [];
  const selection = attempt({
    autoListings: async (name, listings) => {
      assert.equal(name, paid.modelId);
      assert.equal(listings[0]?.offerId, paid.offerId);
      return {
        offers: offers(expensive, {
          ...paid,
          offerId: 'refreshed',
          announcements: 6,
        }),
        partial: true,
      };
    },
    balance: async (id) => {
      reads.push(id);
      return { ...unfunded, channelRemainingAtomic: '100' };
    },
  });
  await selection.run();
  assert.deepEqual(reads, ['refreshed']);
  assert.deepEqual(selection.progress, [
    'Checking seller listings…',
    'Checking channel funds…',
  ]);
  const [result] = selection.results;
  assert.ok(result && 'model' in result);
  assert.equal(result.model.id, 'auto/' + paid.modelId);
  assert.equal(result.model.free, false);
  assert.equal(result.model.providers, paid.announcements);
  assert.equal(result.policyId, paidPolicy.policyId);
});

void test('Auto explains complete and partial catalogs with no budget-fitting offers, without reading funds', async () => {
  for (const partial of [false, true]) {
    const selection = attempt({
      autoListings: async () => ({ offers: offers(expensive), partial }),
    });
    await selection.run();
    assert.deepEqual(selection.results, [
      {
        toast: partial
          ? 'The catalog is partial. No verified seller in these results fits your Auto rates. Try again.'
          : 'No listed seller fits your Auto rates and response limit. Review Billing.',
      },
    ]);
    assert.deepEqual(selection.progress, ['Checking seller listings…']);
  }
  const selection = attempt({
    policy: { ...paidPolicy, autoPrices: undefined },
  });
  await selection.run();
  assert.deepEqual(selection.results, [
    {
      toast:
        'No listed seller fits your Auto rates and response limit. Review Billing.',
    },
  ]);
});
void test('plain insufficient opening funds in a complete catalog still allow Auto selection', async () => {
  const selection = attempt({ balance: async () => unfunded });
  await selection.run();
  assert.equal(selection.results.length, 1);
  const [result] = selection.results;
  assert.ok(result && 'model' in result);
});
void test('partial or unverified funding opens a recovery notice instead of changing the model', async () => {
  const partial = attempt({
    autoListings: async (_name, listings) => ({
      offers: listings,
      partial: true,
    }),
    balance: async () => unfunded,
  });
  await partial.run();
  assert.deepEqual(partial.results, [
    { notice: { kind: PICK_NOTICE.AUTO_PARTIAL, name: paid.modelId } },
  ]);
  const needsFunds = attempt({
    balance: async () => shortRenewal,
    channels: async () => ({ channels: [], solLamports: null }),
  });
  await needsFunds.run();
  assert.deepEqual(needsFunds.results, [
    { notice: { kind: PICK_NOTICE.AUTO_FUNDS, name: paid.modelId } },
  ]);
  const unchecked = attempt({
    balance: async () => {
      throw new Error('synthetic bridge failure');
    },
  });
  await unchecked.run();
  assert.deepEqual(unchecked.results, [
    { notice: { kind: PICK_NOTICE.AUTO_UNCHECKED, name: paid.modelId } },
  ]);
});

void test('Auto refusal falls back to Add Funds or Billing only when the catalog is complete', async () => {
  const addFunds = attempt({
    balance: async () => shortRenewal,
    channels: async () => {
      throw new Error('synthetic channel list failure');
    },
  });
  await addFunds.run();
  assert.deepEqual(addFunds.results, [
    {
      toast: 'Add USDC to open a channel.',
      view: UI_VIEW.PAYMENTS,
      dialog: UI_DIALOG.ADD_FUNDS,
    },
  ]);
  const billing = attempt({
    balance: async () => ({ ...unfunded, balanceAtomic: null }),
  });
  await billing.run();
  assert.deepEqual(billing.results, [
    {
      toast: 'Could not confirm channel funds. Check Billing and try again.',
      view: UI_VIEW.PAYMENTS,
    },
  ]);
  const results: AutoResult[] = [];
  await resolveAutoRefusal({
    name: paid.modelId,
    refusal: {
      policy: paidPolicy,
      observations: [],
      available: SESSION_CODES.CLOSED,
      partial: true,
    },
    channels: async () => assert.fail('unexpected channel list'),
    isCurrent: () => true,
    commit: (result) => {
      results.push(result);
    },
  });
  const [result] = results;
  assert.equal(results.length, 1);
  assert.ok(result && 'toast' in result);
  assert.match(result.toast, /The catalog is partial\. Try again\.$/);
  assert.ok(!('view' in result) && !('dialog' in result));
});
void test('superseding Auto during listings, seller funding or refusal checks prevents stale commits', async () => {
  for (const stage of ['listings', 'funding', 'refusal']) {
    let current = true;
    const reads: string[] = [];
    const selection = attempt({
      networkModels: offers(paid, { ...paid, offerId: 'other' }),
      startAttempt: () => () => current,
      autoListings: async (_name, listings) => {
        if (stage === 'listings') current = false;
        return { offers: listings, partial: false };
      },
      balance: async (id) => {
        reads.push(id);
        if (stage === 'funding') current = false;
        return shortRenewal;
      },
      channels: async () => {
        assert.equal(stage, 'refusal');
        current = false;
        return null;
      },
    });
    await selection.run();
    assert.deepEqual(selection.results, [], stage);
    assert.deepEqual(
      reads,
      stage === 'listings'
        ? []
        : stage === 'funding'
          ? [paid.offerId]
          : [paid.offerId, 'other'],
      stage,
    );
  }
});

void test('only a ready wallet refreshes the buyer and onboarding verification waits for loaded state', () => {
  assert.deepEqual(
    Object.values(WALLET_STATUS).filter(shouldRefreshBuyerForWallet),
    [WALLET_STATUS.READY],
  );
  assert.equal(shouldPersistVerifiedOnboarding(true, null, true), false);
  assert.equal(shouldPersistVerifiedOnboarding(false, undefined, true), false);
  assert.equal(shouldPersistVerifiedOnboarding(false, null, false), false);
  for (const marker of [null, ...Object.values(ONBOARDING_MARKER)])
    assert.equal(
      shouldPersistVerifiedOnboarding(false, marker, true),
      marker !== ONBOARDING_MARKER.VERIFIED,
    );
});
