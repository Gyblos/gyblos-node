import assert from 'node:assert/strict';
import test from 'node:test';

import { ROLE_FILES, ROLE_KEY_FILES } from '@gyblos/config';
import { HTTP_OVER_IROH } from '@gyblos/transport-iroh/constants';

void test('HTTP-over-Iroh wire limits keep their values', () => {
  assert.deepEqual(HTTP_OVER_IROH, {
    bodyBytes: 65536,
    headerBytes: 24576,
    responseBytes: 262144,
    maxHeaders: 32,
    headerTerminatorBytes: 4,
    maxHttpStatus: 599,
    streamCloseCode: 1n,
  });
});

void test('the shared limits module remains a public package subpath', () => {
  assert.equal(
    import.meta.resolve('@gyblos/config/limits'),
    new URL('../packages/config/src/limits.ts', import.meta.url).href,
  );
});

void test('role file and key names inside a role directory are unchanged', () => {
  assert.deepEqual(ROLE_FILES, {
    roleConfig: 'role.json',
    buyerConfig: 'config.toml',
    buyerSelectionLegacy: 'selection.json',
    buyerSelectionMigrated: 'selection.json.migrated',
    buyerApiKeys: 'api-keys.json',
    buyerApiKeysLock: 'api-keys.lock',
    buyerHiddenValues: 'hidden-values.txt',
    buyerProfile: 'github-session.json',
    buyerRefreshLock: 'github-refresh.lock',
    buyerProfileLock: 'github-session.lock',
    buyerInitLock: 'init.lock',
    nodeKey: 'node.key',
    keyRepairLock: 'key-repair.lock',
    trust: 'trust.json',
    status: 'status.json',
    cachedInput: 'cached-input.json',
    telemetry: 'telemetry',
    diagnostics: 'diagnostics',
    receipts: 'receipts',
    payments: 'payments',
    metrics: 'transport.jsonl',
    measurements: 'measurements.jsonl',
    measurementSalt: 'measurement-salt',
    buyerLock: 'buyer.lock',
    recoveryLock: 'recovery.lock',
    staleLockJournal: 'stale-locks.jsonl',
    journal: 'authorization.json',
    reconciliations: 'reconciliations.json',
    calls: 'calls.json',
    identityState: 'identity-state-8004.json',
    identityStateLock: 'identity-state-8004.lock',
    sellerRegistration: 'registration-8004-v1.json',
    sellerRegistrationLock: 'registration-8004-v1.lock',
    publicSequence: 'public-sequence-v2.json',
    publicSequenceLock: 'public-sequence-v2.lock',
    githubVerification: 'github-verification.json',
    promotionBudget: 'promotion-budget-v1.json',
    promotionBudgetLock: 'promotion-budget-v1.lock',
    sellerPromoRedemptions: 'promo-redemptions.json',
    sellerPromoRedemptionsLock: 'promo-redemptions.lock',
    sellerPromoBatches: 'promo-batches.json',
    sellerPromoBatchesLock: 'promo-batches.lock',
  });
  assert.deepEqual(ROLE_KEY_FILES, {
    buyer: 'buyer.json',
    owner: 'owner.json',
    authorizer: 'authorizer.json',
    facilitator: 'facilitator.json',
  });
});
