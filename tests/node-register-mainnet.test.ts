import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { FUNDS_WAIT } from '@gyblos/node/seller-funds';

import { runCli } from '../apps/node/src/cli';
import { registrationConfirmation } from '../apps/node/src/cli-register-identity';
import { REGISTER_ERRORS } from '../apps/node/src/constants';
import { withHome, type Home } from './support/status-fixture';

const INVITE = 'gyb_abcdefghijklmnopqrstuvwxyz';
const OFFER =
  '[[offers]]\nmodel = "qwen3:0.6b"\nreasoning = ["off"]\nengine = { kind = "ollama", url = "http://127.0.0.1:11434/" }\nfree = { daily_token_cap = 20000, per_buyer_cap = 2000 }\n';
const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

async function seller(
  home: Home,
  options: { network?: string; mint?: string; indexUrl?: string } = {},
) {
  const discovery = options.indexUrl
    ? `[discovery]\nurl = "${options.indexUrl}"\n`
    : '';
  await writeFile(
    join(home.root, 'config.toml'),
    `version = 1\n[node]\nnetwork = "${options.network ?? 'mainnet'}"\n${discovery}${OFFER}`,
  );
  const path = join(home.seller, 'role.json');
  const role: unknown = JSON.parse(await readFile(path, 'utf8'));
  assert.ok(role !== null && typeof role === 'object');
  await writeFile(
    path,
    JSON.stringify({
      ...role,
      mint: options.mint ?? SOLANA_CHAINS.mainnet.usdc,
    }),
  );
}

async function register(
  home: Home,
  options: {
    registerIdentity: () => Promise<boolean>;
    terminal?: boolean;
  },
) {
  let fetched = 0;
  let registered = false;
  let stdout = '';
  let stderr = '';
  const urls: string[] = [];
  const code = await runCli(['seller', 'register'], {
    env: { GYBLOS_HOME: home.home, GYBLOS_INVITE: INVITE },
    cwd: home.root,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    prompt: options.terminal === false ? undefined : async () => 'yes',
    registerIdentity: async () => {
      registered = await options.registerIdentity();
      return registered;
    },
    waitForFunds: async (_owner, _lamports, onWaiting) => {
      onWaiting();
      return FUNDS_WAIT.TIMEOUT;
    },
    fetch: async (input) => {
      fetched++;
      urls.push(input);
      return registered
        ? answer(201, { ok: true, status: 'active' })
        : answer(403, { error: 'IDENTITY_NOT_REGISTERED' });
    },
  });
  return { code, fetched, stdout, stderr, urls };
}

void test('seller register: a mainnet seller is refused before the index or any on-chain step while discovery.url is the devnet index', () =>
  withHome(async (home) => {
    await seller(home, { indexUrl: DISCOVERY_INDEX_URLS.devnet });
    let registered = 0;
    const result = await register(home, {
      registerIdentity: async () => {
        registered++;
        return true;
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(REGISTER_ERRORS.NETWORK_MISMATCH));
    assert.match(result.stderr, /discovery\.url is the devnet index/);
    assert.equal(result.fetched, 0);
    assert.equal(registered, 0);
  }));

void test('seller register: a mainnet seller whose role is not set up with mainnet USDC is refused before the index or any on-chain step', () =>
  withHome(async (home) => {
    await seller(home, { mint: SOLANA_CHAINS.devnet.usdc });
    let registered = 0;
    const result = await register(home, {
      registerIdentity: async () => {
        registered++;
        return true;
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(REGISTER_ERRORS.NETWORK_MISMATCH));
    assert.match(result.stderr, /mainnet USDC/);
    assert.equal(result.fetched, 0);
    assert.equal(registered, 0);
  }));

void test('seller register: a devnet seller is refused before the index or any on-chain step while discovery.url is the mainnet index', () =>
  withHome(async (home) => {
    await seller(home, {
      network: 'devnet',
      indexUrl: `${DISCOVERY_INDEX_URLS.mainnet}/`,
    });
    let registered = 0;
    const result = await register(home, {
      registerIdentity: async () => {
        registered++;
        return true;
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, new RegExp(REGISTER_ERRORS.NETWORK_MISMATCH));
    assert.match(result.stderr, /discovery\.url is the mainnet index/);
    assert.equal(result.fetched, 0);
    assert.equal(registered, 0);
  }));

void test('seller register: a mainnet seller registers on chain, then with the default mainnet index', () =>
  withHome(async (home) => {
    await seller(home);
    let registered = 0;
    const result = await register(home, {
      registerIdentity: async () => {
        registered++;
        return true;
      },
    });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(registered, 1);
    assert.equal(result.fetched, 2);
    for (const url of result.urls)
      assert.equal(
        new URL(url).origin,
        new URL(DISCOVERY_INDEX_URLS.mainnet).origin,
      );
    assert.match(result.stdout, /Registered: this seller may now publish/);
  }));

void test('seller register: mainnet SOL hints name neither devnet nor its faucet', () =>
  withHome(async (home) => {
    await seller(home);
    for (const error of [
      new NodeError(NODE_ERROR_CODES.SELLER_REGISTRATION_FUNDS_REQUIRED, {
        missingLamports: 1_000_000n,
        requiredLamports: 6_000_000n,
      }),
      new NodeError(NODE_ERROR_CODES.SELLER_REGISTRATION_SIMULATION_FAILED),
    ])
      for (const terminal of [true, false]) {
        const result = await register(home, {
          terminal,
          registerIdentity: async () => {
            throw error;
          },
        });
        assert.equal(result.code, 1);
        assert.match(result.stderr, /REGISTER_IDENTITY_UNAVAILABLE/);
        assert.match(result.stdout + result.stderr, /SOL/);
        assert.doesNotMatch(result.stdout + result.stderr, /devnet|faucet/i);
      }
  }));

void test('seller register: devnet SOL hints still point at the devnet faucet', () =>
  withHome(async (home) => {
    const result = await register(home, {
      registerIdentity: async () => {
        throw new NodeError(
          NODE_ERROR_CODES.SELLER_REGISTRATION_FUNDS_REQUIRED,
          { missingLamports: 1_000_000n, requiredLamports: 6_000_000n },
        );
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.stdout, /Send devnet SOL to it \(https:\/\/faucet/);
    assert.match(result.stderr, /send devnet SOL to the owner .*faucet/);
  }));

void test('seller register: the mainnet cost prompt says the registration pays real SOL on Solana mainnet; devnet is unchanged', async () => {
  const ask = async (network: 'devnet' | 'mainnet') => {
    let stdout = '';
    const questions: string[] = [];
    const approved = await registrationConfirmation(
      {
        stdout: (text) => {
          stdout += text;
        },
      },
      async (question) => {
        questions.push(question);
        return 'yes';
      },
      network,
    )(12_000_000n);
    assert.equal(approved, true);
    return { stdout, questions };
  };
  const mainnet = await ask('mainnet');
  assert.match(mainnet.stdout, /0\.012000000 SOL.*real SOL on Solana mainnet/);
  assert.deepEqual(mainnet.questions.length, 1);
  assert.match(mainnet.questions[0] ?? '', /mainnet.*real SOL.*\(yes\/no\): $/);
  assert.deepEqual(await ask('devnet'), {
    stdout: 'Estimated registration cost: 0.012000000 SOL.\n',
    questions: ['Sign and submit this registration? (yes/no): '],
  });
});
