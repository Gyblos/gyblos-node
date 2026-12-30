// Pins the values moved out of the former P2P config object so a split by owner cannot change a wire,
// limit, port or file name. Expected values are independent literals on purpose.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_LIMITS,
  FILE_MODES,
  PORTS,
  ROLE_FILES,
  ROLE_KEY_FILES,
  TRANSPORT_LIMITS,
  TRANSPORT_TIMEOUTS,
} from '@gyblos/config';
import { OFFER_LIFETIME_MS } from '@gyblos/core/constants';
import { NODE_KEY_BYTES } from '@gyblos/node/constants';
import {
  HTTP_OVER_IROH,
  IROH_DEADLINES,
} from '@gyblos/transport-iroh/constants';

void test('HTTP-over-Iroh wire limits and internal deadlines keep their values', () => {
  assert.deepEqual(HTTP_OVER_IROH, {
    bodyBytes: 65536,
    headerBytes: 24576,
    responseBytes: 262144,
    maxHeaders: 32,
    headerTerminatorBytes: 4,
    maxHttpStatus: 599,
    streamCloseCode: 1n,
  });
  assert.deepEqual(IROH_DEADLINES, {
    engineProgressMs: 10000,
    ingressMs: 5000,
    turnWaitMs: 2500,
    egressMs: 5000,
    topUpMs: 100_000,
    connectionIdleMs: 30000,
    yieldPlaceMs: 1000,
    connectionLifetimeMs: 900000,
    routePollMs: 100,
  });
});

void test('operator-tunable transport limits, timeouts and ports keep their values', () => {
  assert.deepEqual(TRANSPORT_LIMITS, {
    // A free request costs up to four connections, each attempted twice before its handshake.
    connectionAttemptsPerWindow: 4800,
    connectionAttemptsPerSource: 600,
    connectionAttemptsPerPeer: 300,
    maxConcurrent: 2,
    maxPeerConcurrent: 1,
    maxConnections: 8,
    maxPendingConnections: 8,
    maxPendingPerSource: 2,
    maxPeerConnections: 1,
    maxEgressConcurrent: 8,
    maxPeers: 128,
    requestsPerWindow: 30,
    paidRequestsPerWindow: 120,
    globalRequestsPerWindow: 330,
    rateWindowMs: 60000,
  });
  assert.deepEqual(BUYER_LIMITS, { maxConcurrent: 2 });
  assert.deepEqual(TRANSPORT_TIMEOUTS, { connectMs: 30000, requestMs: 180000 });
  assert.equal(PORTS.buyerProxy, 4031);
  assert.equal(PORTS.seller, 4032);
});

void test('offer, payment-evidence, lock and key values keep their owners and values', () => {
  assert.equal(OFFER_LIFETIME_MS, 240000);
  assert.equal(NODE_KEY_BYTES, 32);
  assert.equal(FILE_MODES.permissionMask, 0o777);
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
    gatewayOwner: 'gateway-owner',
    buyerSelectionLegacy: 'selection.json',
    buyerSelectionMigrated: 'selection.json.migrated',
    buyerApiKeys: 'api-keys.json',
    buyerApiKeysLock: 'api-keys.lock',
    buyerDiscoveryRoutes: 'discovery-routes-v2.json',
    buyerHiddenValues: 'hidden-values.txt',
    buyerProfile: 'github-session.json',
    buyerRefreshLock: 'github-refresh.lock',
    buyerProfileLock: 'github-session.lock',
    buyerInitLock: 'init.lock',
    nodeKey: 'node.key',
    tlsCert: 'tls-cert.pem',
    tlsKey: 'tls-key.pem',
    keyRepairLock: 'key-repair.lock',
    trust: 'trust.json',
    status: 'status.json',
    cachedInput: 'cached-input.json',
    earnings: 'offer-earnings.json',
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
