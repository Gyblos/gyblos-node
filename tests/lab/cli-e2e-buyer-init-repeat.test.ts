import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

const KEPT =
  'Your settings were preserved. To change them, edit the buyer config.toml';

async function freshHome() {
  const workspace = await createAcceptanceWorkspace();
  const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
  const buyerHome = dirname(
    rolePathIn(workspace.environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
  );
  const run = (args: readonly string[], answers?: readonly string[]) =>
    cliE2eRun(['buyer', 'init', ...args], {
      cwd: workspace.root,
      env: cliE2eEnvironment({
        ...workspace.environment,
        HOME: workspace.root,
        GYBLOS_RPC_URL: rpc.url,
        ...(answers ? { [CLI_E2E_ENV.terminal]: '1' } : {}),
      }),
      ...(answers ? { answers } : {}),
    });
  const files = async () => {
    const names = (await readdir(buyerHome, { recursive: true })).sort();
    const texts = await Promise.all(
      names.map((name) =>
        readFile(join(buyerHome, name), 'utf8').catch(() => 'directory'),
      ),
    );
    return names.map((name, index) => [name, texts[index]]);
  };
  const close = async () => {
    await rpc.close();
    await workspace.close();
  };
  return { run, files, close };
}

void test(
  'buyer init a second time keeps every file and says the settings exist',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const home = await freshHome();
    try {
      const first = await home.run([], ['', 'y']);
      assert.equal(first.code, 0, first.stderr);
      const saved = await home.files();
      const again = await home.run([], ['', 'y']);
      assert.deepEqual([again.code, again.stderr.startsWith(KEPT)], [1, true]);
      assert.match(again.stdout, /^Buyer settings already exist at ".*"\.\n$/);
      const json = await home.run(['--json']);
      const document = JSON.parse(json.stdout) as Record<string, unknown>;
      assert.deepEqual([json.code, json.stderr, document.ok], [1, '', false]);
      assert.match(json.stdout, new RegExp(BUYER_INIT_CODES.EXISTS));
      assert.deepEqual(await home.files(), saved);
    } finally {
      await home.close();
    }
  },
);

void test(
  'two buyer init at once save one buyer, and the other one is refused',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const home = await freshHome();
    try {
      const both = await Promise.all([
        home.run(['--json']),
        home.run(['--json']),
      ]);
      assert.deepEqual(both.map(({ code }) => code).sort(), [0, 1]);
      const refused = both.find(({ code }) => code === 1)!;
      assert.match(
        refused.stdout,
        new RegExp(
          `${BUYER_INIT_CODES.EXISTS}|${BUYER_INIT_CODES.UNAVAILABLE}`,
        ),
      );
      const saved = await home.files();
      assert.deepEqual(
        saved.map(([name]) => name),
        ['buyer.json', 'config.toml', 'node.key', 'role.json'],
      );
      const later = await home.run(['--json']);
      assert.match(later.stdout, new RegExp(BUYER_INIT_CODES.EXISTS));
      assert.deepEqual(await home.files(), saved);
    } finally {
      await home.close();
    }
  },
);

void test(
  'buyer init without a terminal saves nothing, and with --json saves the defaults',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const home = await freshHome();
    try {
      const refused = await home.run([]);
      assert.deepEqual(
        [refused.code, refused.stdout, refused.stderr],
        [
          1,
          '',
          'gyblos buyer init needs an interactive terminal. No settings were changed.\n',
        ],
      );
      assert.deepEqual(await home.files(), []);
      const json = await home.run(['--json']);
      const document = JSON.parse(json.stdout) as Record<string, unknown>;
      assert.deepEqual([json.code, json.stderr, document.ok], [0, '', true]);
    } finally {
      await home.close();
    }
  },
);
