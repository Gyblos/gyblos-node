import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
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

const GENESIS = solanaChain(SOLANA_NETWORKS.MAINNET).genesis;

async function freshHome(answer?: () => unknown) {
  const workspace = await createAcceptanceWorkspace();
  const rpc = await genesisRpc(GENESIS, answer);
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
  'a second buyer init is refused while the first one is still running, and the first one saves the buyer',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const events = new EventEmitter();
    const asked = once(events, 'asked');
    const released = once(events, 'released');
    const home = await freshHome(() => {
      events.emit('asked');
      return released.then(() => GENESIS);
    });
    try {
      const first = home.run(['--json']);
      await Promise.race([asked, first]);
      const second = await home.run(['--json']);
      assert.equal(second.code, 1);
      assert.match(second.stdout, new RegExp(BUYER_INIT_CODES.UNAVAILABLE));
      events.emit('released');
      const { code, stdout } = await first;
      assert.equal(code, 0, stdout);
      const saved = await home.files();
      assert.deepEqual(
        saved.map(([name]) => name),
        ['buyer.json', 'config.toml', 'node.key', 'role.json'],
      );
      const later = await home.run(['--json']);
      assert.match(later.stdout, new RegExp(BUYER_INIT_CODES.EXISTS));
      assert.deepEqual(await home.files(), saved);
    } finally {
      events.emit('released');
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
