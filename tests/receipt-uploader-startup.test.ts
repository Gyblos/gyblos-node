// Protects when roles upload and how they describe themselves: release builds always upload to the
// collector, development builds only with an explicit URL; no network is used here.
import assert from 'node:assert/strict';
import test from 'node:test';

import { COLLECTOR_URLS } from '@gyblos/config/collector';
import { DEVNET, MAINNET, SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  collectorUrl,
  uploadClient,
  uploadNetwork,
} from '@gyblos/node/receipt-uploader-startup';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  RECEIPT_UPLOAD_ARCHES,
  RECEIPT_UPLOAD_CLIENTS,
  RECEIPT_UPLOAD_PLATFORMS,
} from '@gyblos/protocol/receipt-upload';

void test('release builds upload to the collector; development builds only with an explicit URL', () => {
  const devnet = SOLANA_NETWORKS.DEVNET;
  assert.equal(collectorUrl({}, devnet), undefined);
  assert.equal(
    collectorUrl({ GYBLOS_VERSION: '0.1.0-beta.12' }, devnet),
    COLLECTOR_URLS.devnet,
  );
  assert.equal(
    collectorUrl({ GYBLOS_COLLECTOR_URL: 'http://localhost:8787/v1/' }, devnet),
    'http://localhost:8787/v1',
  );
  assert.equal(
    collectorUrl(
      {
        GYBLOS_VERSION: '0.1.0-beta.12',
        GYBLOS_COLLECTOR_URL: 'https://staging.example/v1',
      },
      devnet,
    ),
    'https://staging.example/v1',
  );
});

void test("release builds upload to their Solana network's collector, and nowhere without a known network", () => {
  const release = { GYBLOS_VERSION: '0.1.0-beta.12' };
  assert.deepEqual(COLLECTOR_URLS, {
    [SOLANA_NETWORKS.DEVNET]: 'https://collector.gyblos.com/v1',
    [SOLANA_NETWORKS.MAINNET]: 'https://collector-mainnet.gyblos.com/v1',
  });
  assert.equal(
    collectorUrl(release, SOLANA_NETWORKS.DEVNET),
    COLLECTOR_URLS.devnet,
  );
  assert.equal(
    collectorUrl(release, SOLANA_NETWORKS.MAINNET),
    COLLECTOR_URLS.mainnet,
  );
  assert.equal(collectorUrl({}, SOLANA_NETWORKS.MAINNET), undefined);
  assert.equal(collectorUrl(release, undefined), undefined);
  assert.equal(
    collectorUrl(
      { ...release, GYBLOS_COLLECTOR_URL: 'https://staging.example/v1' },
      SOLANA_NETWORKS.MAINNET,
    ),
    'https://staging.example/v1',
  );
});

void test('the client kind, version, platform and architecture describe the running app', () => {
  assert.deepEqual(
    uploadClient(
      P2P_ROLES.SELLER,
      { GYBLOS_VERSION: '0.1.0-beta.12' },
      { platform: 'linux', arch: 'x64' },
    ),
    {
      kind: RECEIPT_UPLOAD_CLIENTS.SELLER_NODE,
      appVersion: '0.1.0-beta.12',
      platform: RECEIPT_UPLOAD_PLATFORMS.LINUX,
      arch: RECEIPT_UPLOAD_ARCHES.X64,
    },
  );
  assert.equal(
    uploadClient(
      P2P_ROLES.BUYER,
      {},
      { platform: 'darwin', arch: 'arm64', electron: '39.0.0' },
    ).kind,
    RECEIPT_UPLOAD_CLIENTS.BUYER_DESKTOP,
  );
  const cli = uploadClient(
    P2P_ROLES.BUYER,
    { GYBLOS_VERSION: 'not a version!' },
    { platform: 'freebsd', arch: 'riscv64' },
  );
  assert.deepEqual(cli, {
    kind: RECEIPT_UPLOAD_CLIENTS.BUYER_CLI,
    appVersion: '0.0.0-dev',
    platform: RECEIPT_UPLOAD_PLATFORMS.OTHER,
    arch: RECEIPT_UPLOAD_ARCHES.OTHER,
  });
});

void test("a role uploads to its configured CAIP-2 network's collector, and nowhere for an unknown network", () => {
  const release = { GYBLOS_VERSION: '0.1.0-beta.12' };
  assert.equal(uploadNetwork(DEVNET), SOLANA_NETWORKS.DEVNET);
  assert.equal(uploadNetwork(MAINNET), SOLANA_NETWORKS.MAINNET);
  assert.equal(uploadNetwork('solana:synthetic'), undefined);
  assert.equal(
    collectorUrl(release, uploadNetwork(MAINNET)),
    COLLECTOR_URLS.mainnet,
  );
  assert.equal(
    collectorUrl(release, uploadNetwork('solana:synthetic')),
    undefined,
  );
  assert.equal(
    collectorUrl(
      { ...release, GYBLOS_COLLECTOR_URL: 'https://staging.example/v1' },
      uploadNetwork('solana:synthetic'),
    ),
    'https://staging.example/v1',
  );
});
