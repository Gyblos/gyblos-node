import assert from 'node:assert/strict';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { test } from 'node:test';

import {
  createPublicHttpsLookup,
  publicHttpsLookup,
} from '@gyblos/transport-https/lookup';

const host = 'seller.example';
const v4 = { address: '93.184.216.34', family: 4 };
const v6 = { address: '2606:4700:4700::1111', family: 6 };

function dial(lookup: LookupFunction, options: LookupOptions = {}) {
  return new Promise<LookupAddress | LookupAddress[]>((resolve, reject) => {
    lookup(host, options, (error, address, family) => {
      if (error) return reject(error);
      if (Array.isArray(address)) return resolve(address);
      if (family === undefined) return reject(Error('missing family'));
      resolve({ address, family });
    });
  });
}

void test('HTTPS dials the checked numeric answers from one complete DNS lookup', async () => {
  const production: LookupFunction = publicHttpsLookup;
  assert.equal(typeof production, 'function');
  let calls = 0;
  const answers = [{ ...v6 }, { ...v4 }];
  const lookup = createPublicHttpsLookup(async (hostname, options) => {
    calls++;
    assert.equal(hostname, host);
    assert.deepEqual(options, { all: true });
    return calls === 1 ? answers : [{ address: '127.0.0.1', family: 4 }];
  });
  const pinned = await dial(lookup, { all: true });
  assert.equal(calls, 1);
  answers[0] = { address: '::1', family: 6 };
  answers[1]!.address = '127.0.0.1';
  assert.deepEqual(pinned, [v6, v4]);
  await assert.rejects(dial(lookup));
  assert.equal(calls, 2);
});

void test('HTTPS honors Node single and all lookup callbacks and family constraints', async () => {
  const lookup = createPublicHttpsLookup(async () => [v6, v4]);
  assert.deepEqual(await dial(lookup), v6);
  assert.deepEqual(await dial(lookup, { family: 0 }), v6);
  assert.deepEqual(await dial(lookup, { family: 4 }), v4);
  assert.deepEqual(await dial(lookup, { family: 'IPv4', all: true }), [v4]);
  assert.deepEqual(await dial(lookup, { family: 6, all: true }), [v6]);
  assert.deepEqual(await dial(lookup, { family: 'IPv6' }), v6);
  await assert.rejects(dial(lookup, { family: 7 }));
  const onlyV4 = createPublicHttpsLookup(async () => [v4]);
  await assert.rejects(dial(onlyV4, { family: 6, all: true }));
});

void test('HTTPS refuses every mixed answer before filtering by requested family', async () => {
  const special = [
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.2',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.10',
    '192.0.2.1',
    '192.31.196.2',
    '192.52.193.1',
    '192.88.99.1',
    '192.168.1.1',
    '192.175.48.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '168.63.129.16',
    '::',
    '::1',
    '::192.168.1.1',
    '::ffff:127.0.0.1',
    '::FFFF:7F00:1',
    '0:0:0:0:0:ffff:a00:1',
    '::ffff:93.184.216.34',
    '64:ff9b::a00:1',
    '64:ff9b:1::1',
    '100::1',
    '2001::1',
    '2001:2::1',
    '2001:20::1',
    '2001:1ff::1',
    '2001:db8::1',
    '2002:7f00:1::1',
    '2620:4f:8000::1',
    '3ffe::1',
    '3fff:fff::1',
    '5f00::1',
    'fc00::1',
    'fd00::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '2606:4700::1%eth0',
  ];
  for (const address of special) {
    const family = isIP(address);
    const lookup = createPublicHttpsLookup(async () => [
      family === 4 ? v6 : v4,
      { address, family },
    ]);
    await assert.rejects(
      dial(lookup, { family: family === 4 ? 6 : 4 }),
      address,
    );
    await assert.rejects(dial(lookup, { all: true }), address);
  }
});

void test('HTTPS preserves public addresses next to non-global prefixes', async () => {
  const addresses = [
    '100.63.255.255',
    '100.128.0.0',
    '172.15.255.255',
    '172.32.0.0',
    '198.20.0.1',
    '2001:200::1',
    '2001:4860::1',
    '2a00:1450::1',
  ];
  const answers = addresses.map((address) => ({
    address,
    family: isIP(address),
  }));
  const lookup = createPublicHttpsLookup(async () => answers);
  assert.deepEqual(await dial(lookup, { all: true }), answers);
});

void test('HTTPS fails closed on empty, malformed or excessive resolver results', async () => {
  for (const answers of [
    [],
    [{ address: 'not-an-ip', family: 0 }],
    [v4, { address: '127.1', family: 4 }],
    [v4, { address: '0127.0.0.1', family: 4 }],
    [v4, { address: v6.address, family: 4 }],
    [v6, { address: v4.address, family: 6 }],
    Array.from({ length: 65 }, () => v4),
  ]) {
    const lookup = createPublicHttpsLookup(async () => answers);
    await assert.rejects(dial(lookup));
    await assert.rejects(dial(lookup, { all: true }));
  }
});

void test('HTTPS hides resolver failures and internal destinations behind one error', async () => {
  const secret = 'synthetic-dns-canary';
  const lookups = [
    createPublicHttpsLookup(async () => {
      throw Error(secret);
    }),
    createPublicHttpsLookup(() => {
      throw Error(secret);
    }),
    createPublicHttpsLookup(async () => [{ address: '10.1.2.3', family: 4 }]),
  ];
  for (const lookup of lookups) {
    await assert.rejects(dial(lookup), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, 'HTTPS destination unavailable');
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});
