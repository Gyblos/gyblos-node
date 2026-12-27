import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { resolveDiscoveredSeller } from '@gyblos/buyer/discovery';
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import {
  IDENTITY_POLICY_CODES,
  IDENTITY_TRUST_SOURCES,
} from '@gyblos/core/constants';
import { DISCOVERY_ERROR_CODES, DiscoveryError } from '@gyblos/discovery-http';

import { discoveryResponse } from './support/buyer-discovery';
import { fixture, origin, other } from './support/buyer-https-discovery';

void test('a channel after restart resolves the original owner on another listed model without quoting it', async (t) => {
  const { open, first, state, nodeId, owner, now } = await fixture(t);
  const config = {
    ...open,
    request: {
      ...open.request,
      maxAtomic: '0',
      selection: { ...open.request.selection, modelId: 'moved' },
    },
  };
  const checked: string[] = [];
  const prepared = {
    config,
    discovery: state,
    identity: {
      verify: async ({ nodeId }: { nodeId: string }) => {
        checked.push(nodeId);
        return { ok: true as const, source: IDENTITY_TRUST_SOURCES.REGISTRY };
      },
    },
  };
  const paths: string[] = [];
  const options = {
    now,
    fetch: async (url: string) => {
      const parsed = new URL(url);
      paths.push(parsed.pathname.split('/').at(-1)!);
      assert.equal(parsed.searchParams.get('transport'), 'https');
      if (parsed.pathname.endsWith('/models'))
        return Response.json({
          models: [{ id: open.request.selection.modelId, sellers: 1 }],
          transport: 'https',
          generatedAt: now(),
        });
      return discoveryResponse(
        parsed.searchParams.get('model') === 'moved' ? [] : [first],
      );
    },
  };
  const found = await resolveDiscoveredSeller(
    prepared,
    { owner, nodeId },
    options,
  );
  assert.ok(checked.length > 0);
  assert.ok(checked.every((id) => id === nodeId));
  assert.deepEqual(paths, ['sellers', 'models', 'sellers']);
  assert.equal(found?.httpsOrigin, origin);
  assert.equal(found?.relayUrl, null);
  assert.deepEqual(found?.directAddresses, []);
  assert.equal(found?.owner, owner);
  const denied = {
    ...prepared,
    identity: {
      verify: async () => ({
        ok: false as const,
        code: IDENTITY_POLICY_CODES.INVALID,
      }),
    },
  };
  assert.equal(
    await resolveDiscoveredSeller(denied, { owner, nodeId }, options),
    undefined,
  );
  assert.equal(
    await resolveDiscoveredSeller(
      { ...prepared, identity: undefined },
      { owner, nodeId },
      options,
    ),
    undefined,
  );
});

void test('a configured origin can restore a channel without consulting any index and never for another owner', async (t) => {
  const { config, manual, nodeId, owner, now } = await fixture(t);
  const explicit = {
    ...manual,
    httpsOrigin: other,
    relayUrl: null,
    directAddresses: [],
  };
  const prepared = {
    config: { ...config, discovery: undefined, sellers: [explicit] },
    discovery: undefined,
  };
  const options = {
    now,
    fetch: async () => assert.fail('must not ask the index'),
  };
  assert.deepEqual(
    await resolveDiscoveredSeller(prepared, { owner, nodeId }, options),
    explicit,
  );
  assert.equal(
    await resolveDiscoveredSeller(
      prepared,
      { owner: '1'.repeat(32), nodeId },
      options,
    ),
    undefined,
  );
});

void test('recovery bounds all model and seller reads together and does not downgrade missing proofs', async (t) => {
  const { config, entry, state, nodeId, owner, now } = await fixture(t);
  const requests: URL[] = [];
  const prepared = { config, discovery: state };
  const fetch = async (url: string) => {
    const parsed = new URL(url);
    requests.push(parsed);
    if (parsed.pathname.endsWith('/models'))
      return Response.json({
        models: Array.from(
          { length: BUYER_DISCOVERY.recoveryReads + 8 },
          (_, i) => ({ id: 'other-' + i, sellers: 1 }),
        ),
        transport: 'https',
        generatedAt: now(),
      });
    return discoveryResponse([entry]);
  };
  assert.equal(
    await resolveDiscoveredSeller(prepared, { owner, nodeId }, { now, fetch }),
    undefined,
  );
  assert.equal(requests.length, BUYER_DISCOVERY.recoveryReads);
  assert.ok(
    requests.every((url) => url.searchParams.get('transport') === 'https'),
  );
});

void test('recovery distinguishes failed index reads from an unavailable or invalid owner', async (t) => {
  const { config, state, nodeId, owner, now } = await fixture(t);
  const automatic = {
    ...config,
    discovery: { ...config.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const prepared = { config: automatic, discovery: state };
  let calls = 0;
  const options = {
    now,
    fetch: async () => {
      calls++;
      throw Error('index offline');
    },
  };
  await assert.rejects(
    resolveDiscoveredSeller(prepared, { owner, nodeId }, options),
    (error) =>
      error instanceof DiscoveryError &&
      error.code === DISCOVERY_ERROR_CODES.NETWORK,
  );
  assert.equal(
    await resolveDiscoveredSeller(
      prepared,
      { owner: '1'.repeat(32), nodeId },
      options,
    ),
    undefined,
  );
  await assert.rejects(
    resolveDiscoveredSeller(
      prepared,
      { owner, nodeId },
      { ...options, signal: AbortSignal.abort() },
    ),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});
