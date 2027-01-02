// Only explicit buyer settings and the selected relay credential may reach the child.
import assert from 'node:assert/strict';
import test from 'node:test';

import { BUYER_RELAY_ONLY_ENV } from '@gyblos/config';
import {
  BUYER_TRANSPORT_ENV,
  buyerTransport,
  SOLANA_NETWORKS,
} from '@gyblos/config/network';
import { buyerEnvironment } from '@gyblos/desktop/x402-managed';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

import { devnetEnvironment } from './support/desktop-network';

void test('managed buyer preserves custom relays without inheriting unrelated secrets', () => {
  const environment = devnetEnvironment(
    '/synthetic-home',
    'synthetic-selected-token',
    {
      PATH: '/synthetic/bin',
      HOME: '/synthetic-user',
      TMPDIR: '/synthetic-tmp',
      GYBLOS_HOME: '/wrong-home',
      GYBLOS_RELAY_TOKEN: 'wrong-token',
      GYBLOS_RELAYS: 'https://relay.example.com/',
      [BUYER_RELAY_ONLY_ENV]: '0',
      UNRELATED_SECRET: 'synthetic-private',
    },
  );
  assert.deepEqual(environment, {
    PATH: '/synthetic/bin',
    HOME: '/synthetic-user',
    TMPDIR: '/synthetic-tmp',
    GYBLOS_HOME: '/synthetic-home',
    [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: 'devnet',
    GYBLOS_RELAY_TOKEN: 'synthetic-selected-token',
    GYBLOS_RELAYS: 'https://relay.example.com/',
    [BUYER_RELAY_ONLY_ENV]: '0',
  });
  assert.throws(() =>
    devnetEnvironment('/synthetic-home', 'synthetic-selected-token', {
      GYBLOS_RELAYS: 'x'.repeat(9000),
    }),
  );
});

void test('desktop catalog and buyer worker agree on the validated transport policy', () => {
  const child = (settings: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
    devnetEnvironment('/synthetic-home', undefined, settings);
  for (const settings of [
    {},
    { [BUYER_TRANSPORT_ENV]: 'auto' },
    { [BUYER_TRANSPORT_ENV]: 'iroh' },
    { [BUYER_TRANSPORT_ENV]: 'https' },
    { [BUYER_RELAY_ONLY_ENV]: '1' },
    { [BUYER_RELAY_ONLY_ENV]: '1', [BUYER_TRANSPORT_ENV]: 'auto' },
  ]) {
    const worker = child(settings);
    assert.equal(buyerTransport(worker), buyerTransport(settings));
    assert.equal(
      BUYER_TRANSPORT_ENV in worker,
      BUYER_TRANSPORT_ENV in settings,
    );
  }
  for (const settings of [
    { [BUYER_TRANSPORT_ENV]: 'unexpected' },
    { [BUYER_TRANSPORT_ENV]: 'https', [BUYER_RELAY_ONLY_ENV]: '1' },
    { [BUYER_TRANSPORT_ENV]: 'https', GYBLOS_IROH_BIND: '127.0.0.1:8080' },
  ])
    assert.throws(() => child(settings), /GYBLOS_BUYER_TRANSPORT/);
});

void test('a packaged desktop passes only its release version and a configured collector URL', () => {
  const environment: NodeJS.ProcessEnv = buyerEnvironment(
    '/synthetic-home',
    undefined,
    { GYBLOS_COLLECTOR_URL: 'https://staging.example/v1', UNRELATED: 'x' },
    '0.1.0-beta.12',
    SOLANA_NETWORKS.DEVNET,
  );
  assert.equal(environment.GYBLOS_VERSION, '0.1.0-beta.12');
  assert.equal(environment.GYBLOS_COLLECTOR_URL, 'https://staging.example/v1');
  assert.equal(environment.UNRELATED, undefined);
  const development: NodeJS.ProcessEnv = devnetEnvironment(
    '/synthetic-home',
    undefined,
    {},
  );
  assert.equal(development.GYBLOS_VERSION, undefined);
  const malformed: NodeJS.ProcessEnv = buyerEnvironment(
    '/synthetic-home',
    undefined,
    {},
    'bad version!',
    SOLANA_NETWORKS.DEVNET,
  );
  assert.equal(malformed.GYBLOS_VERSION, undefined);
});
