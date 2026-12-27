import assert from 'node:assert/strict';
import test from 'node:test';

import * as network from '@gyblos/config/network';

void test('buyer transport defaults to automatic and only accepts the canonical operator values', () => {
  assert.equal(network.BUYER_TRANSPORT_ENV, 'GYBLOS_BUYER_TRANSPORT');
  assert.deepEqual(network.BUYER_TRANSPORT, {
    AUTO: 'auto',
    HTTPS: 'https',
    IROH: 'iroh',
  });
  assert.equal(network.buyerTransport({}), 'auto');
  for (const mode of ['auto', 'iroh', 'https']) {
    const config = { GYBLOS_BUYER_TRANSPORT: mode };
    assert.equal(network.buyerTransport(config), mode);
    assert.equal(
      network.buyerTransport({ ...config, GYBLOS_BUYER_RELAY_ONLY: '0' }),
      mode,
    );
  }
  for (const mode of [
    '',
    'HTTPS',
    'auto ',
    ' https',
    'http',
    'wss',
    'x-canary',
  ])
    assert.throws(
      () => network.buyerTransport({ GYBLOS_BUYER_TRANSPORT: mode }),
      (error) => error instanceof Error && !error.message.includes('x-canary'),
    );
});

void test('relay-only pins Iroh and forced HTTPS rejects incompatible operator settings', () => {
  for (const mode of [undefined, 'auto', 'iroh'])
    assert.equal(
      network.buyerTransport({
        GYBLOS_BUYER_TRANSPORT: mode,
        GYBLOS_BUYER_RELAY_ONLY: '1',
      }),
      'iroh',
    );
  for (const conflict of [
    { GYBLOS_BUYER_RELAY_ONLY: '1' },
    { GYBLOS_IROH_BIND: '127.0.0.1:5555' },
    { GYBLOS_IROH_EXTERNAL_ADDR: '192.0.2.7:5555' },
  ])
    assert.throws(() =>
      network.buyerTransport({ ...conflict, GYBLOS_BUYER_TRANSPORT: 'https' }),
    );
});
