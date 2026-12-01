import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';

import { runCli } from '../apps/node/src/cli';
import { withHome, type Home } from './support/status-fixture';

const MAINNET = SOLANA_CHAINS.mainnet;
const DEVNET = SOLANA_CHAINS.devnet;

async function rpc(
  home: Home,
  args: string[],
  options: {
    env?: Record<string, string>;
    genesis?: string;
  } = {},
) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(['seller', 'rpc', ...args], {
    env: { GYBLOS_HOME: home.home, ...options.env },
    cwd: home.root,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    genesis: async () => {
      if (!options.genesis) throw new Error('no network in this test');
      return options.genesis;
    },
  });
  return { code, stdout, stderr };
}

const rolePath = (home: Home) => join(home.seller, 'role.json');
const role = async (home: Home) =>
  JSON.parse(await readFile(rolePath(home), 'utf8')) as Record<string, unknown>;
async function sellMainnetUsdc(home: Home) {
  await writeFile(
    rolePath(home),
    JSON.stringify({ ...(await role(home)), mint: MAINNET.usdc }),
  );
}

void test('seller rpc: a malformed GYBLOS_RPC_URL never blocks show, reset or the URL check', () =>
  withHome(async (home) => {
    const env = { GYBLOS_RPC_URL: 'ftp://rpc.example.com' };
    const shown = await rpc(home, [], { env });
    assert.equal(shown.code, 0, shown.stderr);
    const set = await rpc(home, ['set'], { env });
    assert.equal(set.code, 1);
    assert.match(set.stderr, /not an https URL/);
    const reset = await rpc(home, ['reset'], { env });
    assert.equal(reset.code, 0, reset.stderr);
    assert.equal((await role(home)).rpcUrl, DEVNET.rpcUrl);
  }));

void test('seller rpc: a mainnet USDC seller resets to the mainnet RPC without a config file', () =>
  withHome(async (home) => {
    await sellMainnetUsdc(home);
    const reset = await rpc(home, ['reset']);
    assert.equal(reset.code, 0, reset.stderr);
    assert.equal((await role(home)).rpcUrl, MAINNET.rpcUrl);
    assert.match((await rpc(home, [])).stdout, /public mainnet RPC/);
  }));

void test('seller rpc set: a mainnet USDC seller saves only an RPC that answers as mainnet', () =>
  withHome(async (home) => {
    await sellMainnetUsdc(home);
    const url = 'https://mainnet.example-rpc.com/';
    const refused = await rpc(home, ['set'], {
      env: { GYBLOS_RPC_URL: url },
      genesis: DEVNET.genesis,
    });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /did not answer as Solana mainnet/);
    assert.notEqual((await role(home)).rpcUrl, url);
    const saved = await rpc(home, ['set'], {
      env: { GYBLOS_RPC_URL: url },
      genesis: MAINNET.genesis,
    });
    assert.equal(saved.code, 0, saved.stderr);
    assert.equal((await role(home)).rpcUrl, url);
  }));
