import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { prepareConfiguredBuyerSelection } from '@gyblos/buyer/selection-runtime';
import { createSharedListings } from '@gyblos/buyer/shared-listing';
import { homeLayout } from '@gyblos/config/home';
import { BUYER_TRANSPORT } from '@gyblos/config/network';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { catalogDigestV2, signPublicV2 } from '@gyblos/protocol/public-v2';

import { discoveryResponse } from './support/buyer-discovery';
import { fixture, origin, other } from './support/buyer-https-discovery';
import { renewalRig } from './support/renewal-rig';

void test('HTTPS discovery only returns the verified origin on the dial target', async (t) => {
  const { config, first, home, state, now } = await fixture(t);
  const readings: unknown[] = [];
  const paths: string[] = [];
  const found = await discoverBuyerSellers(config, state, {
    now,
    fetch: async (url) => {
      paths.push(url);
      return discoveryResponse([first]);
    },
    verified: (row) => readings.push(row),
  });
  assert.equal(new URL(paths[0]!).searchParams.get('transport'), 'https');
  assert.deepEqual(found.sellers, [
    {
      ...config.sellers[0]!,
      httpsOrigin: origin,
      relayUrl: null,
      directAddresses: [],
    },
  ]);
  assert.equal(readings.length, 1);
  assert.ok(!JSON.stringify(readings).includes(origin));
  const file = join(
    homeLayout(home.environment).roles.buyer,
    BUYER_DISCOVERY.stateFile,
  );
  assert.ok(!(await readFile(file, 'utf8')).includes(origin));
});

void test('open HTTPS discovery requires the registered owner and respects exclusions without a relay', async (t) => {
  const { open, state, read, nodeId, owner, first } = await fixture(t);
  const confirmed = { ...read([first]), verifyIdentity: async () => true };
  const found = await discoverBuyerSellers(open, state, confirmed);
  assert.deepEqual(found.sellers, [
    { owner, nodeId, httpsOrigin: origin, relayUrl: null, directAddresses: [] },
  ]);
  assert.deepEqual(
    (
      await discoverBuyerSellers(open, state, {
        ...confirmed,
        excluded: new Set([nodeId]),
      })
    ).sellers,
    [],
  );
  assert.deepEqual(
    (
      await discoverBuyerSellers(open, state, {
        ...confirmed,
        verifyIdentity: async () => false,
      })
    ).sellers,
    [],
  );
});

void test('a restart cannot substitute a replayed or missing route for the latest signed presence', async (t) => {
  const {
    config,
    first,
    second,
    entry,
    state,
    read,
    home,
    nodeId,
    owner,
    now,
  } = await fixture(t);
  const current = await second();
  const observed = await discoverBuyerSellers(config, state, read([current]));
  assert.equal(observed.sellers[0]?.httpsOrigin, other);
  const restarted = await buyerDiscoveryState(home.environment);
  const known = async () => [
    { nodeId, owner, selection: config.request.selection, answeredAt: now() },
  ];
  for (const rows of [
    [],
    [entry],
    [first],
    [{ ...current, httpsProof: first.httpsProof }],
  ]) {
    const found = await discoverBuyerSellers(config, restarted, {
      ...read(rows),
      known,
    });
    assert.deepEqual(found.sellers, []);
  }
  const fresh = await discoverBuyerSellers(config, restarted, read([current]));
  assert.equal(fresh.sellers[0]?.httpsOrigin, other);
});

void test('an operator-configured HTTPS origin wins even when a newer listing advertises another origin', async (t) => {
  const { config, manual, second, state, read } = await fixture(t);
  const configured = {
    ...manual,
    httpsOrigin: origin,
    relayUrl: null,
    directAddresses: [],
  };
  const held = await discoverBuyerSellers(
    { ...config, sellers: [configured] },
    state,
    read([await second()]),
  );
  assert.deepEqual(held.sellers, [configured]);
});

void test('shared discovery pages for HTTPS and Iroh cannot cross even for the same model', async (t) => {
  const { run, config, entry, first, now, state } = await fixture(t);
  const listings = createSharedListings();
  const seen: string[] = [];
  const pageKeys: string[] = [];
  const options = {
    listings,
    askedAt: 0,
    now,
    page: <T>(key: string, read: () => Promise<T>) => {
      pageKeys.push(key);
      return read();
    },
    fetch: async (url: string) => {
      const https = new URL(url).searchParams.get('transport') === 'https';
      seen.push(https ? 'https' : 'iroh');
      return discoveryResponse([https ? first : entry]);
    },
  };
  const native = await discoverBuyerSellers(run.config, state, options);
  assert.deepEqual(native.sellers, run.config.sellers);
  const found = await discoverBuyerSellers(config, state, options);
  assert.equal(found.sellers[0]?.httpsOrigin, origin);
  assert.deepEqual(seen, ['iroh', 'https']);
  assert.equal(new Set(pageKeys).size, 2);
});

void test('the prepared buyer selects automatic discovery by default and relay-only always uses Iroh', async (t) => {
  const { run, home } = await fixture(t);
  for (const [env, mode] of [
    [{}, 'auto'],
    [{ GYBLOS_BUYER_TRANSPORT: 'https' }, 'https'],
    [{ GYBLOS_BUYER_RELAY_ONLY: '1' }, 'iroh'],
  ] as const) {
    const prepared = await prepareConfiguredBuyerSelection(
      { ...home.environment, ...env },
      run.config,
    );
    assert.equal(prepared.config.discovery?.transport, mode);
    assert.equal('transport' in run.config.discovery, false);
  }
});

void test('automatic discovery preserves fixed manual routes and forced HTTPS cannot widen manual trust', async (t) => {
  const { manual, config, read, state, first } = await fixture(t);
  const bound = { ...config, sellers: [manual] };
  const automatic = {
    ...bound,
    discovery: { ...bound.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  assert.deepEqual(
    (await discoverBuyerSellers(automatic, state, read([first]))).sellers,
    [manual],
  );
  assert.deepEqual(
    (await discoverBuyerSellers(bound, state, read([first]))).sellers,
    [],
  );
});

void test('mixed discovery distinguishes signed HTTPS-only, dual and legacy Iroh targets', async (t) => {
  const { open, run, entry, state, now, first, owner, nodeId } =
    await fixture(t);
  const dual = {
    ...entry,
    httpsProof: await sellerHttpsProof(
      entry.presence,
      origin,
      run.nodeSigner,
      true,
    ),
  };
  const relay = 'https://relay.example.com';
  const auto = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const base = { nodeId, owner, directAddresses: [] };
  for (const [row, expected] of [
    [entry, { ...base, relayUrl: relay }],
    [first, { ...base, httpsOrigin: origin, relayUrl: null }],
    [
      dual,
      { ...base, httpsOrigin: origin, irohAvailable: true, relayUrl: relay },
    ],
  ] as const) {
    const urls: string[] = [];
    const result = await discoverBuyerSellers(auto, state, {
      now,
      verifyIdentity: async () => true,
      openRelay: relay,
      fetch: async (url) => {
        urls.push(url);
        return discoveryResponse([row]);
      },
    });
    assert.equal(new URL(urls[0]!).searchParams.get('transport'), 'auto');
    assert.deepEqual(result.sellers, [expected]);
  }
});

void test('automatic discovery does not revive an unlisted HTTPS seller as an Iroh endpoint', async (t) => {
  const { open, first, state, read, nodeId, owner, now } = await fixture(t);
  const auto = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const common = {
    verifyIdentity: async () => true,
    openRelay: 'https://relay.example.com',
  };
  const found = await discoverBuyerSellers(auto, state, {
    ...common,
    ...read([first]),
  });
  assert.equal(found.sellers[0]?.httpsOrigin, origin);
  const known = async () => [
    { nodeId, owner, selection: open.request.selection, answeredAt: now() },
  ];
  const absent = await discoverBuyerSellers(auto, state, {
    ...common,
    ...read([]),
    known,
  });
  assert.deepEqual(absent.sellers, []);
  assert.equal(absent.unlisted, undefined);
});

void test('an automatic buyer keeps a still-valid HTTPS route after a direct presence renewal but cannot substitute another origin', async (t) => {
  const { open, first, run, state, read, second } = await fixture(t);
  const config = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const find = (rows: unknown[]) =>
    discoverBuyerSellers(config, state, {
      ...read(rows),
      verifyIdentity: async () => true,
      openRelay: 'https://relay.example.com',
    });
  assert.equal((await find([first])).sellers[0]?.httpsOrigin, origin);
  const latest = await second();
  assert.ok(latest.presence.record.kind === 'presence');
  await state.observe({ ...run.known, presence: latest.presence.record });
  const altered = {
    ...first,
    httpsProof: await sellerHttpsProof(first.presence, other, run.nodeSigner),
  };
  assert.deepEqual((await find([altered])).sellers, []);
  assert.equal((await find([first])).sellers[0]?.httpsOrigin, origin);
  assert.equal((await find([latest])).sellers[0]?.httpsOrigin, other);
  assert.deepEqual((await find([first])).sellers, []);
});

void test('a verified automatic Iroh route survives a newer direct presence, but a later HTTPS-only listing retires it', async (t) => {
  const { open, entry, state, read, nodeId, owner, now, run, second, home } =
    await fixture(t);
  const config = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const known = async () => [
    { nodeId, owner, selection: open.request.selection, answeredAt: now() },
  ];
  const options = {
    openRelay: 'https://relay.example.com',
    verifyIdentity: async () => true,
    known,
  };
  const select = (rows: unknown[], session = state) =>
    discoverBuyerSellers(config, session, { ...options, ...read(rows) });
  assert.equal((await select([])).sellers.length, 0);
  assert.equal((await select([entry])).sellers.length, 1);
  const latest = await second();
  assert.ok(latest.presence.record.kind === 'presence');
  await state.observe({ ...run.known, presence: latest.presence.record });
  assert.equal((await select([entry])).sellers.length, 1);
  const absent = await select([]);
  assert.equal(absent.sellers[0]?.relayUrl, options.openRelay);
  assert.ok(absent.unlisted?.has(nodeId));
  const restarted = await buyerDiscoveryState(home.environment);
  assert.deepEqual((await select([], restarted)).sellers, []);
  assert.equal((await select([latest])).sellers[0]?.httpsOrigin, other);
  assert.deepEqual((await select([])).sellers, []);
  assert.deepEqual((await select([entry])).sellers, []);
});

for (const web of [false, true])
  void test(
    'a restarted automatic buyer can reuse exactly the verified listing after direct renewal over ' +
      (web ? 'HTTPS' : 'Iroh'),
    async (t) => {
      const { open, entry, first, state, read, home, run, second } =
        await fixture(t);
      const config = {
        ...open,
        discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
      };
      const find = (session: typeof state, rows: unknown[]) =>
        discoverBuyerSellers(config, session, {
          ...read(rows),
          verifyIdentity: async () => true,
          openRelay: 'https://relay.example.com',
        });
      const source = web ? first : entry;
      const initial = await find(state, [source]);
      assert.equal(initial.sellers.length, 1);
      const update = await second();
      assert.ok(update.presence.record.kind === 'presence');
      assert.ok(
        await state.observe({ ...run.known, presence: update.presence.record }),
      );
      const memo = await readFile(
        join(
          homeLayout(home.environment).roles.buyer,
          BUYER_DISCOVERY.routeFile,
        ),
        'utf8',
      );
      assert.doesNotMatch(memo, /https?:|example|origin|nodeId/);
      assert.ok(!memo.includes(run.catalog.nodeId));
      const again = await buyerDiscoveryState(home.environment);
      assert.deepEqual((await find(again, [])).sellers, []);
      assert.deepEqual((await find(again, [web ? entry : first])).sellers, []);
      assert.deepEqual((await find(again, [source])).sellers, initial.sellers);
      assert.equal(
        (await find(again, [update])).sellers[0]?.httpsOrigin,
        other,
      );
      const caughtUp = await buyerDiscoveryState(home.environment);
      assert.deepEqual((await find(caughtUp, [source])).sellers, []);
      const fresh = {
        ...entry,
        presence: await signPublicV2(
          {
            ...update.presence.record,
            sequence: update.presence.record.sequence + 1,
          },
          run.nodeSigner,
        ),
      };
      assert.equal((await find(again, [fresh])).sellers.length, 1);
      const last = await buyerDiscoveryState(home.environment);
      assert.deepEqual((await find(last, [source])).sellers, []);
    },
  );

void test('a direct catalog change on a known Iroh channel still allows a fresh price check while unlisted', async (t) => {
  const { open, entry, state, read, run, nodeId, owner, now } =
    await fixture(t);
  const config = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const find = (rows: unknown[]) =>
    discoverBuyerSellers(config, state, {
      ...read(rows),
      verifyIdentity: async () => true,
      openRelay: 'https://relay.example.com',
      known: async () => [
        { nodeId, owner, selection: open.request.selection, answeredAt: now() },
      ],
    });
  assert.equal((await find([entry])).sellers.length, 1);
  const sequence = entry.presence.record.sequence + 1;
  const catalog = { ...run.known.catalog, sequence };
  const presence = {
    ...run.known.presence!,
    sequence: sequence + 1,
    catalogDigest: await catalogDigestV2(catalog),
  };
  assert.ok(await state.observe({ ...run.known, catalog, presence }));
  const unlisted = await find([]);
  assert.ok(unlisted.unlisted?.has(nodeId));
  assert.equal(unlisted.sellers[0]?.nodeId, nodeId);
  assert.deepEqual((await find([entry])).sellers, []);
});

void test('the quoted winner carries the verified route of a configured seller for later execution', async (t) => {
  const rig = await renewalRig(
    t,
    (run) => [
      async () =>
        discoveryResponse([
          {
            ...run.entry,
            httpsProof: await sellerHttpsProof(
              run.entry.presence,
              origin,
              run.nodeSigner,
            ),
          },
        ]),
    ],
    (config) => ({
      ...config,
      discovery: { ...config.discovery, transport: BUYER_TRANSPORT.HTTPS },
    }),
  );
  const winner = await rig.select();
  assert.equal(winner.seller?.httpsOrigin, origin);
  assert.equal(winner.seller?.relayUrl, null);
});
