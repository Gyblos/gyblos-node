// Plain http is accepted for an RPC URL only on a loopback host, wherever the URL is read or written.
// A refusal names the setting, never the value. Offline and synthetic: no endpoint is contacted.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_RPC_URL, homeLayout, ROLE_FILES } from '@gyblos/config';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { configurationRpcUrl } from '@gyblos/node/configuration';
import {
  NODE_CONFIG_ISSUE_CODES,
  NODE_ERROR_CODES,
  ROLE_CONFIG_SCHEMA_VERSION,
} from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { resolveNodeConfig } from '@gyblos/node/node-config-resolve';
import { setRoleRpcUrl } from '@gyblos/node/role-rpc';
import { loadRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

const ADDRESS = '2vXUXK2rJTPtb7Wx9em4W9FdgtfD6HTnFxZz5oirLVcH';
const ROLE = {
  schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
  role: P2P_ROLES.BUYER,
  assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
  rpcUrl: DEVNET_RPC_URL,
  mint: ADDRESS,
  nodeId: '1'.repeat(64),
  buyer: ADDRESS,
};
const REMOTE_HTTP = 'http://rpc.example.com/';
const ACCEPTED = [
  'https://rpc.example.com/',
  'http://127.0.0.1:8899',
  'http://localhost:8899/',
  'http://[::1]:8899',
];
const REFUSED = [
  REMOTE_HTTP,
  'http://10.0.0.5:8899',
  'http://0.0.0.0:8899',
  'http://127.0.0.1.example.com:8899',
  'ftp://rpc.example.com',
  'not a url',
];

function refusesSetting(setting: string, host: string) {
  return (error: unknown) =>
    error instanceof NodeError &&
    error.code === NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION &&
    error.message.includes(setting) &&
    !error.message.includes(host);
}

async function withHome(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-rpc-scheme-'));
  const original = process.cwd();
  try {
    process.chdir(directory);
    await mkdir(homeLayout(process.env).roles.buyer, { recursive: true });
    await run(directory);
  } finally {
    process.chdir(original);
    await rm(directory, { recursive: true, force: true });
  }
}

void test('an RPC URL is https, or plain http only on a loopback host', () => {
  for (const url of ACCEPTED)
    assert.equal(
      configurationRpcUrl(
        url,
        NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION,
        'rpcUrl',
      ),
      url,
    );
  for (const url of REFUSED)
    assert.throws(
      () =>
        configurationRpcUrl(
          url,
          NODE_ERROR_CODES.INVALID_ROLE_CONFIGURATION,
          'rpcUrl',
        ),
      refusesSetting('rpcUrl', 'rpc.example.com'),
      url,
    );
});

void test('a stored role with a remote plain-http RPC is refused on load and on rewrite', async () => {
  await withHome(async () => {
    const path = join(
      homeLayout(process.env).roles.buyer,
      ROLE_FILES.roleConfig,
    );
    await writeFile(path, JSON.stringify({ ...ROLE, rpcUrl: REMOTE_HTTP }));
    await assert.rejects(
      loadRole(P2P_ROLES.BUYER, process.env),
      refusesSetting('rpcUrl', 'rpc.example.com'),
    );
    await writeFile(path, JSON.stringify(ROLE));
    const before = await readFile(path, 'utf8');
    await assert.rejects(
      setRoleRpcUrl(P2P_ROLES.BUYER, REMOTE_HTTP, process.env),
      refusesSetting('rpcUrl', 'rpc.example.com'),
    );
    assert.equal(await readFile(path, 'utf8'), before);
  });
});

void test('the environment RPC is refused as an insecure URL, like the flag and the file', () => {
  const remote = resolveNodeConfig({ env: { GYBLOS_RPC_URL: REMOTE_HTTP } });
  assert.deepEqual(remote.ok ? [] : remote.issues, [
    { code: NODE_CONFIG_ISSUE_CODES.INSECURE_URL, path: 'env.GYBLOS_RPC_URL' },
  ]);
  const local = resolveNodeConfig({
    env: { GYBLOS_RPC_URL: 'http://localhost:8899' },
  });
  assert.ok(local.ok);
  assert.equal(local.settings.rpcUrl, 'http://localhost:8899');
});
