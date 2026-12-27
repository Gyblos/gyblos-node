import assert from 'node:assert/strict';
import { test } from 'node:test';

import type {
  BuyerSelectionConfig,
  StaticControlSeller,
} from '@gyblos/buyer/selection-config';
import { sessionDestination } from '@gyblos/buyer/session-manager';
import { BUYER_TRANSPORT, type BuyerTransport } from '@gyblos/config/network';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { DISCOVERY_ERROR_CODES, DiscoveryError } from '@gyblos/discovery-http';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { PeerAddress } from '@gyblos/protocol/peer';
import type { BatchTarget } from '@gyblos/transport-iroh/batch-client';
import { primaryRelayUrl } from '@gyblos/transport-iroh/endpoint';

import { controlFixture } from './support/control-fixture';
import { HTTPS_TEST_ORIGIN } from './support/https-peer';

const terms = {
  sellerNodeId:
    'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
  owner: 'owner',
};
const binding = { nodeId: terms.sellerNodeId, owner: terms.owner };
const https: StaticControlSeller = {
  ...binding,
  relayUrl: null,
  directAddresses: [],
  httpsOrigin: HTTPS_TEST_ORIGIN,
};
const iroh: StaticControlSeller = {
  ...binding,
  relayUrl: primaryRelayUrl(),
  directAddresses: [],
};
const dual = { ...iroh, httpsOrigin: HTTPS_TEST_ORIGIN, irohAvailable: true };

async function route(
  target: BatchTarget<PeerAddress>,
  signal = new AbortController().signal,
) {
  return typeof target === 'function' ? target(signal) : target;
}
async function fixture(
  transport: BuyerTransport,
  result: StaticControlSeller | Error | undefined,
  sellers: StaticControlSeller[] = [],
) {
  const { request, catalog } = await controlFixture();
  const config: BuyerSelectionConfig = {
    request: {
      ...request.params,
      lowestReasoning: null,
      minimumBadge: SELLER_BADGES.DECLARED_USAGE,
      retention: [catalog.dataPolicy.retention],
    },
    discovery: {
      baseUrl: 'https://index.example.test',
      open: true,
      maxPages: 1,
      transport,
    },
    sellers,
  };
  const prepared = { config, discovery: undefined };
  const selections = new Map<string, { seller: StaticControlSeller }>();
  const reads: AbortSignal[] = [];
  const destination = sessionDestination(
    { prepared, relayOnly: false },
    { selections },
    async (input, target, options) => {
      assert.equal(input, prepared);
      assert.deepEqual(target, binding);
      assert.ok(options?.signal);
      reads.push(options.signal);
      if (result instanceof Error) throw result;
      return result;
    },
  );
  return {
    destination: destination(terms),
    anotherClient: () => destination(terms),
    reads,
    config,
    selections,
  };
}

void test('a restored HTTPS channel resolves only its original seller when a peer operation starts', async () => {
  const f = await fixture(BUYER_TRANSPORT.HTTPS, https);
  assert.deepEqual(f.reads, []);
  const signal = new AbortController().signal;
  const target = await route(f.destination, signal);
  assert.equal(target.httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.equal(target.id().toString(), binding.nodeId);
  assert.equal(target.relayUrl(), null);
  assert.deepEqual(f.reads, [signal]);
  assert.deepEqual(f.config.sellers, []);
});

void test('a restored client uses the current selection at dial time without another index read', async () => {
  const f = await fixture(BUYER_TRANSPORT.AUTO, undefined);
  f.selections.set('a', { seller: dual });
  const target = await route(f.destination);
  assert.equal(target.httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.equal(target.irohAvailable, true);
  assert.equal(target.relayUrl(), iroh.relayUrl);
  f.selections.delete('a');
  f.selections.set('b', { seller: https });
  assert.equal((await route(f.destination)).irohAvailable, undefined);
  assert.deepEqual(f.reads, []);
});

void test('an explicit pin takes precedence over a different selected route for the same seller', async () => {
  const f = await fixture(BUYER_TRANSPORT.AUTO, undefined, [https]);
  f.selections.set('a', { seller: iroh });
  assert.equal((await route(f.destination)).httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.deepEqual(f.reads, []);
  const manual = await fixture(BUYER_TRANSPORT.HTTPS, https, [
    { ...iroh, manualTrust: true },
  ]);
  await assert.rejects(route(manual.destination), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.deepEqual(manual.reads, []);
});

void test('only forced HTTPS can augment a pinned Iroh address with a verified origin', async () => {
  const f = await fixture(BUYER_TRANSPORT.HTTPS, https, [iroh]);
  assert.equal((await route(f.destination)).httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.equal(f.reads.length, 1);
  const automatic = await fixture(BUYER_TRANSPORT.AUTO, https, [iroh]);
  assert.equal((await route(automatic.destination)).httpsOrigin, undefined);
  assert.deepEqual(automatic.reads, []);
});

void test('a forced mode keeps only the allowed route of a dual static seller', async () => {
  const web = await fixture(BUYER_TRANSPORT.HTTPS, undefined, [dual]);
  const webAddress = await route(web.destination);
  assert.equal(webAddress.httpsOrigin, HTTPS_TEST_ORIGIN);
  assert.equal(webAddress.irohAvailable, undefined);
  assert.equal(webAddress.relayUrl(), null);
  assert.deepEqual(web.reads, []);
  const native = await fixture(BUYER_TRANSPORT.IROH, undefined, [dual]);
  const nativeAddress = await route(native.destination);
  assert.equal(nativeAddress.httpsOrigin, undefined);
  assert.equal(nativeAddress.id().toString(), binding.nodeId);
  assert.deepEqual(native.reads, []);
});

void test('a dual pin without address hints can reopen over the configured relay with or without discovery', async () => {
  const pin = { ...https, irohAvailable: true };
  const f = await fixture(BUYER_TRANSPORT.IROH, undefined, [pin]);
  const target = await route(f.destination);
  assert.equal(target.relayUrl(), primaryRelayUrl());
  assert.equal(target.httpsOrigin, undefined);
  assert.deepEqual(f.reads, []);
  delete f.config.discovery;
  const dest = sessionDestination(
    { prepared: { config: f.config, discovery: undefined }, relayOnly: true },
    { selections: new Map() },
  );
  const direct = await route(dest(terms));
  assert.equal(direct.relayUrl(), primaryRelayUrl());
  assert.equal(direct.httpsOrigin, undefined);
  const forced = await fixture(BUYER_TRANSPORT.HTTPS, undefined, [pin]);
  assert.equal((await route(forced.destination)).relayUrl(), null);
});

void test('restored channels reject changed owners, missing listings and incompatible routes', async () => {
  const changed = { ...https, owner: 'different' };
  const pinned = await fixture(BUYER_TRANSPORT.AUTO, https, [changed]);
  await assert.rejects(route(pinned.destination), {
    code: SESSION_CODES.BINDING,
  });
  assert.deepEqual(pinned.reads, []);
  for (const result of [changed, { ...https, nodeId: 'a'.repeat(64) }]) {
    const f = await fixture(BUYER_TRANSPORT.AUTO, result);
    await assert.rejects(route(f.destination), { code: SESSION_CODES.BINDING });
  }
  for (const result of [undefined, iroh]) {
    const f = await fixture(BUYER_TRANSPORT.HTTPS, result);
    await assert.rejects(route(f.destination), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  }
  const withdrawn = await fixture(BUYER_TRANSPORT.AUTO, undefined);
  await assert.rejects(route(withdrawn.destination), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('Iroh restart remains independent of the index and auto only falls back on an outage', async () => {
  const outage = new DiscoveryError(DISCOVERY_ERROR_CODES.NETWORK);
  const legacy = await fixture(BUYER_TRANSPORT.IROH, outage);
  const direct = await route(legacy.destination);
  assert.equal(direct.id().toString(), binding.nodeId);
  assert.deepEqual(legacy.reads, []);
  const f = await fixture(BUYER_TRANSPORT.AUTO, outage);
  assert.equal((await route(f.destination)).relayUrl(), direct.relayUrl());
  assert.equal(f.reads.length, 1);
  const forced = await fixture(BUYER_TRANSPORT.HTTPS, outage);
  await assert.rejects(route(forced.destination), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  for (const code of [
    DISCOVERY_ERROR_CODES.INVALID_SIGNATURE,
    DISCOVERY_ERROR_CODES.CANCELLED,
  ]) {
    const rejected = await fixture(
      BUYER_TRANSPORT.AUTO,
      new DiscoveryError(code),
    );
    await assert.rejects(route(rejected.destination), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  }
});

void test('a cancelled recovery does not start discovery or dial a fallback', async () => {
  const f = await fixture(BUYER_TRANSPORT.AUTO, https);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(route(f.destination, cancel.signal), {
    name: 'AbortError',
  });
  assert.deepEqual(f.reads, []);
});

void test('a separate top-up for the same HTTPS-only session does not downgrade during an outage', async () => {
  const f = await fixture(
    BUYER_TRANSPORT.AUTO,
    new DiscoveryError(DISCOVERY_ERROR_CODES.TIMEOUT),
  );
  f.selections.set('a', { seller: https });
  assert.equal((await route(f.destination)).httpsOrigin, HTTPS_TEST_ORIGIN);
  f.selections.clear();
  await assert.rejects(route(f.anotherClient()), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(f.reads.length, 1);
});
