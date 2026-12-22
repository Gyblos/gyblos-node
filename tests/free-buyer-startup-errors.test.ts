// `pnpm buyer:free` startup failures name the missing piece and the next step instead of one generic
// Spawns the real entry against a disposable home; no network, relay or wallet funding.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { writeBuyerConfig } from './support/buyer-config';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const SELECTION = {
  request: {
    selection: { modelId: 'qwen3-0.6b', variant: null, quantization: 'Q4_K_M' },
    reasoning: 'off',
    lowestReasoning: null,
    network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    asset: MINT,
    maxTokens: 64,
    maxAtomic: '0',
    priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    minimumBadge: 'declared-usage',
    retention: ['none'],
  },
  sellers: [
    {
      owner: '4NxTufBox2MsDggn9yF2vEZ6TE55ZkcgoEY5Kuv1oRTP',
      nodeId:
        '5482bad2e0f534be4d92525ff99953bc146531e1696d43e92289f246ef0bd738',
      relayUrl: null,
      directAddresses: [],
    },
  ],
};

function run(
  script: string,
  home: string,
  args: string[] = [],
  extra: Record<string, string> = {},
) {
  return spawnSync(process.execPath, ['--import', 'tsx', script, ...args], {
    cwd: REPOSITORY_ROOT,
    env: {
      PATH: process.env.PATH,
      TMPDIR: process.env.TMPDIR,
      GYBLOS_HOME: home,
      ...extra,
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
}
const start = (home: string, extra?: Record<string, string>) =>
  run('tests/support/signed-buyer-child.ts', home, ['buyer', 'free'], extra);

void test('buyer:free explains each startup failure without printing the home path', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-free-start-'));
  try {
    const noRole = run('apps/node/src/bin.ts', home, ['buyer', 'free']);
    assert.equal(noRole.status, 1);
    assert.equal(
      noRole.stderr,
      'No buyer settings found in this home. Run `gyblos buyer init` first. It keeps a wallet and payment records that are already here.\n',
    );

    const setup = run('apps/node/src/bin.ts', home, [
      'setup',
      '--role',
      'buyer',
      '--mint',
      MINT,
    ]);
    assert.equal(setup.status, 0, setup.stderr);
    const noSelection = start(home);
    assert.match(
      noSelection.stderr,
      /^Could not start the buyer: create config\.toml in the buyer home/,
    );

    const path = join(home, 'buyer', 'config.toml');
    await writeFile(path, 'version = [broken', { mode: 0o600 });
    assert.match(
      start(home).stderr,
      /^Could not start the buyer: the buyer config\.toml is not valid/,
    );

    await writeBuyerConfig(path, {
      ...SELECTION,
      request: { ...SELECTION.request, maxTokens: 32769 },
    });
    assert.match(
      start(home).stderr,
      /^Could not start the buyer: request\.max_tokens in the buyer config\.toml must be at most 32768$/m,
    );

    await writeBuyerConfig(path, SELECTION);
    // The relay token is optional; one that is set must still be well formed.
    const badToken = start(home, { GYBLOS_RELAY_TOKEN: 'short' });
    assert.match(
      badToken.stderr,
      /^Could not start the buyer: check GYBLOS_RELAYS and, if set, GYBLOS_RELAY_TOKEN/,
    );
    assert.equal(badToken.stderr.includes('short'), false);

    const LOGIN =
      'Could not start the buyer: sign in with `gyblos buyer login`, then retry';
    const signedOut = run('apps/node/src/bin.ts', home, ['buyer', 'chat']);
    assert.deepEqual(
      [signedOut.status, signedOut.stdout, signedOut.stderr],
      [1, '', LOGIN + '\n'],
    );
    const document = run('apps/node/src/bin.ts', home, [
      'buyer',
      'chat',
      '--json',
    ]);
    assert.deepEqual([document.status, document.stderr], [1, '']);
    assert.deepEqual(JSON.parse(document.stdout), {
      ok: false,
      version: 1,
      code: 'CLI_CREDENTIALS_REJECTED',
      message: LOGIN,
      remediation: 'Supply valid credentials for this provider.',
      detail: {
        code: 'FREE_BUYER_CONFIGURATION_REQUIRED',
        reason: 'BUYER_LOGIN_REQUIRED',
      },
    });

    for (const result of [noRole, noSelection, badToken])
      assert.equal(result.stderr.includes(home), false, result.stderr);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
