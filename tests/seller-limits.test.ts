// config.toml [limits] tunes the seller's capacity within hard ceilings; omitted keys keep today's values.
// Pure: parsed synthetic files, the settings resolver and the in-memory limiters; no network or engine.
import assert from 'node:assert/strict';
import test from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { FREE_EXECUTION_ADMISSION } from '@gyblos/core/constants';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { createConnectionAdmission } from '@gyblos/transport-iroh/admission';
import { CONNECTION_FAMILIES } from '@gyblos/transport-iroh/constants';
import { createPeerLimiter } from '@gyblos/transport-iroh/limiter';

import { BASE, FREE_SELLER_OFFER } from './support/node-config-fixtures';

function settings(limits: string) {
  const parsed = parseNodeConfig(
    `${BASE}${FREE_SELLER_OFFER}[limits]\n${limits}\n`,
  );
  assert.ok(parsed.ok, JSON.stringify(!parsed.ok && parsed.issues));
  return sellerSettings(parsed.config, {}).limits;
}

function issues(limits: string) {
  const parsed = parseNodeConfig(
    `${BASE}${FREE_SELLER_OFFER}[limits]\n${limits}\n`,
  );
  assert.equal(parsed.ok, false, limits);
  return !parsed.ok && parsed.issues.map(({ code, path }) => ({ code, path }));
}

// Distinct buyers, one per pool slot, that get a request lease when the server registers them; the pool
// size itself is enforced by connection admission.
function connectedBuyers(limits: ReturnType<typeof settings>) {
  const limiter = createPeerLimiter(() => 0, limits.transport);
  let admitted = 0;
  for (let index = 0; index < limits.transport.maxConnections; index++)
    if (limiter.register(`buyer-${index}`, CONNECTION_FAMILIES.DATA))
      admitted++;
  return admitted;
}

void test('without [limits] the seller keeps the built-in limits', () => {
  const parsed = parseNodeConfig(BASE + FREE_SELLER_OFFER);
  assert.ok(parsed.ok);
  assert.deepEqual(sellerSettings(parsed.config, {}).limits, {
    transport: TRANSPORT_LIMITS,
    maxFreeBuyers: FREE_EXECUTION_ADMISSION.maxBuyers,
    maxSessions: BATCH_SESSION_DEFAULTS.maxSessions,
    longRequests: true,
  });
});

void test('[limits] values reach the transport limits the seller serves with', () => {
  const limits = settings(
    [
      'max_connections = 16',
      'requests_per_minute = 60',
      'global_requests_per_minute = 1024',
      'max_free_buyers_per_day = 10',
    ].join('\n'),
  );
  assert.deepEqual(limits, {
    transport: {
      ...TRANSPORT_LIMITS,
      maxConnections: 16,
      requestsPerWindow: 60,
      paidRequestsPerWindow: 60,
      globalRequestsPerWindow: 1024,
      // Raised with the request rate: a free request costs up to four connections and eight attempts.
      connectionAttemptsPerPeer: 300,
      connectionAttemptsPerSource: 600,
      connectionAttemptsPerWindow: 8192,
    },
    maxFreeBuyers: 10,
    maxSessions: BATCH_SESSION_DEFAULTS.maxSessions,
    longRequests: true,
  });

  // One buyer gets 60 requests per window instead of 30.
  const limiter = createPeerLimiter(() => 0, limits.transport);
  let admitted = 0;
  for (let index = 0; index < 100; index++) {
    const release = limiter.enter('buyer');
    if (!release) break;
    release();
    admitted++;
  }
  assert.equal(admitted, 60);

  // ...and four connections for each, so a free buyer is not capped below 60 requests.
  const admission = createConnectionAdmission(() => 0, limits.transport);
  let connections = 0;
  for (let index = 0; index < 400; index++) {
    const release = admission.established('buyer', CONNECTION_FAMILIES.DATA);
    if (!release) break;
    release();
    connections++;
  }
  assert.equal(connections, 300);

  // Every one of the 16 connections can be held by a different buyer.
  assert.equal(connectedBuyers(limits), 16);
});

void test('max_concurrent_requests raises what a full seller needs, and explicit keys win', () => {
  const five = settings('max_concurrent_requests = 5');
  assert.equal(five.maxConcurrentRequests, 5);
  assert.equal(five.transport.maxConcurrent, 10);
  assert.equal(five.transport.maxConnections, 20);
  assert.equal(five.transport.requestsPerWindow, 30);
  assert.equal(five.transport.paidRequestsPerWindow, 120);
  assert.equal(five.transport.globalRequestsPerWindow, 1050);
  assert.equal(five.transport.connectionAttemptsPerWindow, 8400);
  assert.equal(connectedBuyers(five), 20);

  const most = settings('max_concurrent_requests = 16');
  assert.equal(most.transport.maxConcurrent, 32);
  assert.equal(most.transport.maxConnections, 64);
  assert.equal(most.transport.globalRequestsPerWindow, 3360);
  assert.equal(connectedBuyers(most), 64);

  const explicit = settings(
    'max_concurrent_requests = 5\nmax_connections = 15\nglobal_requests_per_minute = 450',
  );
  assert.equal(explicit.transport.maxConcurrent, 10);
  assert.equal(explicit.transport.maxConnections, 15);
  assert.equal(explicit.transport.globalRequestsPerWindow, 450);
});

void test('the smallest accepted pool holds three connections for every request', () => {
  for (const requests of [2, 5, 16]) {
    const file = (connections: number) =>
      `max_concurrent_requests = ${requests}\nmax_connections = ${connections}`;
    const accepted = (connections: number) =>
      parseNodeConfig(
        `${BASE}${FREE_SELLER_OFFER}[limits]\n${file(connections)}\n`,
      ).ok;
    let connections = 1;
    while (!accepted(connections)) connections++;
    const admission = createConnectionAdmission(
      () => 0,
      settings(file(connections)).transport,
    );
    const buyers = Array.from({ length: requests }, (_, index) => `${index}`);
    for (const family of [
      CONNECTION_FAMILIES.DATA,
      CONNECTION_FAMILIES.CONTROL,
      CONNECTION_FAMILIES.STOP,
    ])
      for (const buyer of buyers)
        assert.ok(
          admission.established(buyer, family),
          `${family} refused with ${requests} requests and ${connections} connections`,
        );
  }
});

void test('max_concurrent_requests = 1 changes no other limit', () => {
  const { transport, maxConcurrentRequests } = settings(
    'max_concurrent_requests = 1',
  );
  assert.equal(maxConcurrentRequests, 1);
  assert.deepEqual(transport, TRANSPORT_LIMITS);
});

void test('every accepted [limits] file admits a full connection pool', () => {
  for (const toml of [
    '',
    'max_connections = 64\nrequests_per_minute = 16\nglobal_requests_per_minute = 1024',
    'max_connections = 8\nrequests_per_minute = 120\nglobal_requests_per_minute = 1024',
    'max_connections = 1\nrequests_per_minute = 120\nglobal_requests_per_minute = 120',
    'max_concurrent_requests = 2',
    'max_concurrent_requests = 16\nrequests_per_minute = 120',
    'max_concurrent_requests = 3\nmax_connections = 9',
    'max_concurrent_requests = 1\nmax_connections = 1',
  ]) {
    const limits = settings(toml);
    assert.equal(
      connectedBuyers(limits),
      limits.transport.maxConnections,
      toml,
    );
  }
});

void test('[limits] refuses values outside the ceilings and budgets that cannot cover the pool', () => {
  for (const [toml, path] of [
    ['max_connections = 0', 'limits.max_connections'],
    ['max_connections = 65', 'limits.max_connections'],
    ['requests_per_minute = 121', 'limits.requests_per_minute'],
    ['global_requests_per_minute = 1025', 'limits.global_requests_per_minute'],
    ['max_free_buyers_per_day = 65537', 'limits.max_free_buyers_per_day'],
    ['requests_per_minute = 60', 'limits.requests_per_minute'],
    ['max_connections = 16', 'limits.max_connections'],
    // A total set too low is named even though the per-buyer value is the default.
    ['global_requests_per_minute = 10', 'limits.global_requests_per_minute'],
    // The total is named first when several keys are set.
    [
      'max_connections = 64\nrequests_per_minute = 120\nglobal_requests_per_minute = 1024',
      'limits.global_requests_per_minute',
    ],
    ['max_concurrent_requests = 0', 'limits.max_concurrent_requests'],
    ['max_concurrent_requests = 501', 'limits.max_concurrent_requests'],
    [
      'max_concurrent_requests = 5\nmax_connections = 14',
      'limits.max_connections',
    ],
    [
      'max_concurrent_requests = 5\nglobal_requests_per_minute = 256',
      'limits.global_requests_per_minute',
    ],
    // An out-of-range value is the only issue; the budget is not checked against a fallback.
    [
      'requests_per_minute = 100\nglobal_requests_per_minute = 5000',
      'limits.global_requests_per_minute',
    ],
  ] as const)
    assert.deepEqual(issues(toml), [{ code: 'INVALID_LIMIT', path }], toml);

  assert.deepEqual(issues('max_peer_connections = 2'), [
    { code: 'UNKNOWN_KEY', path: 'limits.max_peer_connections' },
  ]);
  assert.deepEqual(issues('max_concurrent = 4'), [
    { code: 'UNKNOWN_KEY', path: 'limits.max_concurrent' },
  ]);
  assert.deepEqual(issues('max_connections = 8.0'), [
    { code: 'WRONG_TYPE', path: 'limits.max_connections' },
  ]);
  const notTable = parseNodeConfig(
    BASE.replace('[node]', 'limits = 8\n[node]'),
  );
  assert.deepEqual(
    !notTable.ok && notTable.issues.map(({ code, path }) => ({ code, path })),
    [{ code: 'WRONG_TYPE', path: 'limits' }],
  );
});

void test('C03 a configured engine may admit 500 generations without growing the connection pool unboundedly', () => {
  for (const n of [32, 128, 200, 500]) {
    const limits = settings('max_concurrent_requests = ' + n);
    assert.equal(limits.maxConcurrentRequests, n);
    assert.ok(limits.transport.maxConnections <= 64);
    assert.ok(limits.transport.maxConcurrent >= n);
  }
  assert.ok(issues('max_concurrent_requests = 501'));
});
