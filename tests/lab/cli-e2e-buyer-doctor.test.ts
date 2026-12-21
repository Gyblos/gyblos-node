import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import {
  LOCALHOST,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { parseRoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import { cliE2ePorts } from '../support/cli-e2e-port';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

interface DoctorDocument {
  ok: boolean;
  data?: {
    command: string;
    online: boolean;
    checks: { check: string; status: string }[];
  };
}

async function emptyIndex() {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(
      JSON.stringify({ sellers: [], next: null, generatedAt: Date.now() }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${LOCALHOST}:${port}/v1`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

async function closedIndexUrl() {
  const ports = cliE2ePorts();
  const port = await ports.reserve();
  await ports.release();
  return `http://${LOCALHOST}:${port}/v1`;
}

async function replaceDiscovery(
  environment: Record<string, string>,
  from: string,
  to: string,
) {
  const path = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
  const text = await readFile(path, 'utf8');
  assert.ok(text.includes(from), 'the buyer config names the index');
  await writeFile(path, text.replaceAll(from, to));
}

async function buyerWallet(environment: Record<string, string>) {
  const role = parseRoleConfig(
    JSON.parse(
      await readFile(
        rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
        'utf8',
      ),
    ),
  );
  if (role.role !== P2P_ROLES.BUYER)
    throw new Error('the buyer role is missing');
  return role.buyer;
}

function walletAccount(owner: string) {
  return {
    lamports: 2_000_000_000,
    executable: false,
    owner: TOKEN_PROGRAM_ADDRESS,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner,
          mint: MAINNET_USDC,
          state: 'initialized',
          tokenAmount: { amount: '2000000' },
        },
      },
    },
  };
}

const statuses = (document: DoctorDocument) =>
  Object.fromEntries(
    (document.data?.checks ?? []).map(({ check, status }) => [check, status]),
  );

void test(
  'buyer doctor checks the setup offline, then reads the RPC, the balance and the index with --online',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const genesis = solanaChain(SOLANA_NETWORKS.MAINNET).genesis;
    let account: unknown = null;
    const rpc = await genesisRpc(genesis, (method) =>
      method === 'getAccountInfo'
        ? { context: { slot: 1 }, value: account }
        : genesis,
    );
    const index = await emptyIndex();
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      };
      const beforeInit = await cliE2eRun(['buyer', 'doctor'], options);
      assert.equal(beforeInit.code, 1);
      assert.match(beforeInit.stdout, /FAIL\s+home/);

      const init = await cliE2eRun(['buyer', 'init', '--json'], options);
      assert.equal(init.code, 0, init.stderr || init.stdout);
      const max = await cliE2eRun(['buyer', 'max', '0.5', '--json'], options);
      assert.equal(max.code, 0, max.stderr || max.stdout);
      await replaceDiscovery(
        workspace.environment,
        DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET],
        index.url,
      );
      account = walletAccount(await buyerWallet(workspace.environment));

      const offline = await cliE2eRun(['buyer', 'doctor', '--json'], options);
      assert.equal(offline.code, 0, offline.stderr || offline.stdout);
      const local = JSON.parse(offline.stdout) as DoctorDocument;
      assert.equal(local.ok, true);
      assert.equal(local.data?.command, 'doctor');
      assert.deepEqual(statuses(local), {
        home: 'OK',
        config: 'OK',
        'sign-in': 'WARN',
      });

      const online = await cliE2eRun(['buyer', 'doctor', '--online'], options);
      assert.equal(online.code, 0, online.stderr || online.stdout);
      assert.match(online.stdout, /OK\s+rpc/);
      assert.match(online.stdout, /OK\s+usdc/);
      assert.match(online.stdout, /WARN\s+discovery/);
      assert.doesNotMatch(online.stdout, new RegExp(rpc.url));

      await replaceDiscovery(
        workspace.environment,
        index.url,
        await closedIndexUrl(),
      );
      const unreadable = await cliE2eRun(
        ['buyer', 'doctor', '--online', '--json'],
        options,
      );
      assert.equal(unreadable.code, 1);
      const failed = JSON.parse(unreadable.stdout) as DoctorDocument;
      assert.equal(failed.ok, true);
      assert.equal(statuses(failed).discovery, 'FAIL');
    } finally {
      await index.close();
      await rpc.close();
      await workspace.close();
    }
  },
);
