import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import {
  DEVNET_RPC_URL,
  DEVNET_USDC,
  FILE_MODES,
  LOCALHOST,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import { parseRoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

const ZERO_OWNER = '11111111111111111111111111111111';
const SELLER_NODE = 'cd'.repeat(32);

interface GenesisRpc {
  url: string;
  close(): Promise<void>;
}

async function genesisRpc(genesis: string): Promise<GenesisRpc> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const id =
        typeof body === 'object' && body !== null && 'id' in body
          ? body.id
          : null;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id, result: genesis }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${LOCALHOST}:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

function buyerRoleJson(rpcUrl: string, mint: string) {
  return JSON.stringify({
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    role: P2P_ROLES.BUYER,
    rpcUrl,
    mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: SELLER_NODE,
    buyer: ZERO_OWNER,
  });
}

function sellerRoleJson(mint: string) {
  return JSON.stringify({
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    role: P2P_ROLES.SELLER,
    rpcUrl: DEVNET_RPC_URL,
    mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: SELLER_NODE,
    owner: ZERO_OWNER,
  });
}

function failureCode(stdout: string) {
  const document: unknown = JSON.parse(stdout);
  assert.ok(typeof document === 'object' && document !== null);
  assert.equal('ok' in document && document.ok, false, stdout);
  assert.ok('detail' in document, stdout);
  const { detail } = document;
  assert.ok(typeof detail === 'object' && detail !== null && 'code' in detail);
  return detail.code;
}

function successNetwork(stdout: string) {
  const document: unknown = JSON.parse(stdout);
  assert.ok(typeof document === 'object' && document !== null);
  assert.equal('ok' in document && document.ok, true, stdout);
  assert.ok('data' in document);
  const { data } = document;
  assert.ok(typeof data === 'object' && data !== null && 'network' in data);
  return data.network;
}

async function roleMint(
  root: { environment: Record<string, string> },
  role: typeof P2P_ROLES.BUYER | typeof P2P_ROLES.SELLER,
) {
  const config = parseRoleConfig(
    JSON.parse(
      await readFile(
        rolePathIn(root.environment, role, ROLE_FILES.roleConfig),
        'utf8',
      ),
    ),
  );
  return config.mint;
}

void test(
  'buyer init without --network creates a mainnet buyer home',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
    try {
      const init = await cliE2eRun(['buyer', 'init', '--json'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      });
      assert.equal(init.code, 0, init.stderr || init.stdout);
      assert.equal(await roleMint(workspace, P2P_ROLES.BUYER), MAINNET_USDC);
      const config = await readFile(
        rolePathIn(
          workspace.environment,
          P2P_ROLES.BUYER,
          ROLE_FILES.buyerConfig,
        ),
        'utf8',
      );
      assert.match(config, /^lifetime_ms = 85800000$/m);
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer init refuses to switch a devnet home to mainnet, --json names the code, and --network devnet completes it',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const devnet = await genesisRpc(
      solanaChain(SOLANA_NETWORKS.DEVNET).genesis,
    );
    try {
      const rolePath = rolePathIn(
        workspace.environment,
        P2P_ROLES.BUYER,
        ROLE_FILES.roleConfig,
      );
      await writeFile(rolePath, buyerRoleJson(devnet.url, DEVNET_USDC), {
        mode: FILE_MODES.privateFile,
      });
      const env = cliE2eEnvironment({
        ...workspace.environment,
        GYBLOS_RPC_URL: devnet.url,
      });
      const refused = await cliE2eRun(['buyer', 'init', '--json'], {
        cwd: workspace.root,
        env,
      });
      assert.equal(refused.code, 1, refused.stdout || refused.stderr);
      assert.equal(failureCode(refused.stdout), 'BUYER_INIT_NETWORK_CHANGE');
      const configPath = rolePathIn(
        workspace.environment,
        P2P_ROLES.BUYER,
        ROLE_FILES.buyerConfig,
      );
      await assert.rejects(lstat(configPath), { code: 'ENOENT' });

      const completed = await cliE2eRun(
        ['buyer', 'init', '--network', 'devnet', '--json'],
        { cwd: workspace.root, env },
      );
      assert.equal(completed.code, 0, completed.stderr || completed.stdout);
      assert.equal(await roleMint(workspace, P2P_ROLES.BUYER), DEVNET_USDC);
      await lstat(configPath);
    } finally {
      await devnet.close();
      await workspace.close();
    }
  },
);

void test(
  'seller init refuses to switch a devnet home to mainnet with --force, and --network keeps it on devnet',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const configPath = join(workspace.root, 'config.toml');
      const env = cliE2eEnvironment({
        ...workspace.environment,
        GYBLOS_CONFIG: configPath,
      });
      const created = await cliE2eRun(
        ['seller', 'init', '--network', 'devnet', '--json'],
        { cwd: workspace.root, env },
      );
      assert.equal(created.code, 0, created.stderr || created.stdout);
      assert.equal(successNetwork(created.stdout), 'devnet');
      const before = await readFile(configPath, 'utf8');
      assert.match(before, /^network = "devnet"$/m);

      const refused = await cliE2eRun(['seller', 'init', '--force', '--json'], {
        cwd: workspace.root,
        env,
      });
      assert.equal(refused.code, 1, refused.stdout || refused.stderr);
      assert.equal(failureCode(refused.stdout), 'INIT_NETWORK_CHANGE');
      assert.equal(await readFile(configPath, 'utf8'), before);

      const kept = await cliE2eRun(
        ['seller', 'init', '--force', '--network', 'devnet', '--json'],
        { cwd: workspace.root, env },
      );
      assert.equal(kept.code, 0, kept.stderr || kept.stdout);
      assert.equal(successNetwork(kept.stdout), 'devnet');
      assert.match(await readFile(configPath, 'utf8'), /^network = "devnet"$/m);
    } finally {
      await workspace.close();
    }
  },
);

void test(
  'seller init in source mode refuses a devnet seller role under the default home',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const rolePath = join(
        workspace.root,
        '.local',
        'gyblos',
        'seller',
        ROLE_FILES.roleConfig,
      );
      await mkdir(dirname(rolePath), {
        recursive: true,
        mode: FILE_MODES.privateDirectory,
      });
      await writeFile(rolePath, sellerRoleJson(DEVNET_USDC), {
        mode: FILE_MODES.privateFile,
      });
      const init = await cliE2eRun(['seller', 'init', '--json'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({}),
      });
      assert.equal(init.code, 1, init.stdout || init.stderr);
      assert.equal(failureCode(init.stdout), 'INIT_NETWORK_CHANGE');
      await assert.rejects(lstat(join(workspace.root, 'config.toml')), {
        code: 'ENOENT',
      });

      await rm(rolePath);
      const control = await cliE2eRun(['seller', 'init', '--json'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({}),
      });
      assert.equal(control.code, 0, control.stderr || control.stdout);
      assert.equal(successNetwork(control.stdout), 'mainnet');
    } finally {
      await workspace.close();
    }
  },
);
