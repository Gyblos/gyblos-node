import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEVNET_USDC,
  MAINNET_USDC,
  ROLE_FILES,
  ROLE_KEY_FILES,
} from '@gyblos/config';
import { BUYER_API_KEYS } from '@gyblos/protocol/buyer-api-keys';

import {
  commandsOf,
  mainnetRoot,
  WINDOWS,
} from './support/install-ps1-harness';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

void test('install.ps1 pins the canonical USDC mints and takes -Network mainnet|devnet', () => {
  const source = readFileSync(join(REPOSITORY_ROOT, 'install.ps1'), 'utf8');
  const value = (name: string) =>
    source.match(new RegExp(`^\\$${name} = '([^']+)'$`, 'm'))?.[1];
  assert.equal(value('Mint'), DEVNET_USDC);
  assert.equal(value('MainnetMint'), MAINNET_USDC);
  assert.match(
    source,
    /param\(\[string\]\$Command = '', \[string\]\$Network = ''\)/,
  );
  assert.match(source, /\[-Network mainnet\|devnet\]/);
  assert.match(source, /\$null \| & \$Release seller rpc set/);
  assert.match(source, /" -Network \$Net"/);
  assert.match(source, /function Default-Network/);
  assert.ok(source.includes(`StartsWith('${BUYER_API_KEYS.TOKEN_PREFIX}')`));
  assert.doesNotMatch(source, /GYBLOS_OLLAMA_URL/);
  assert.match(source, /^\$Ollama = 'http:\/\/127\.0\.0\.1:11434'$/m);
  assert.match(source, /seller\\node\.key/);
  assert.match(
    source,
    /function Set-Publish\(\[string\]\$Value\) \{\s*Check-ServiceHome/,
  );
  assert.match(source, / -cmatch /);
  assert.match(source, /-ceq 'node'/);
  assert.match(source, /\^\\\[\(\[\^\\\]\]\*\)\\\]/);
  assert.match(source, /Normalize-Home/);
  for (const file of [
    ROLE_FILES.nodeKey,
    ROLE_KEY_FILES.owner,
    ROLE_KEY_FILES.authorizer,
    ROLE_KEY_FILES.facilitator,
  ])
    assert.ok(source.includes(`seller\\${file}`), file);
});

const RPC = 'https://rpc.example.com/v1?key=secret123';
const RPC2 = 'https://other.example.com/v2?key=other456';

void test(
  'windows mainnet: -Network mainnet installs a mainnet home, resumes it, applies a new RPC to an existing role, and refuses a devnet rerun',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const t = await mainnetRoot();
    try {
      const first = await t.run({ GYBLOS_RPC_URL: RPC }, '-Network', 'mainnet');
      assert.equal(first.code, 0, first.output);
      const config = await readFile(join(t.home, 'config.toml'), 'utf8');
      assert.match(config, /^network = "mainnet"$/m);
      assert.doesNotMatch(config, /devnet/);
      assert.match(config, /real SOL/);
      const commands = await commandsOf(t.log);
      assert.ok(
        commands.includes(`setup --role seller --mint ${MAINNET_USDC}`),
        commands.join('\n'),
      );
      assert.match(first.output, /Mainnet install: a dependable mainnet RPC/);
      assert.match(first.output, /Mainnet has no faucet\./);
      assert.match(first.output, /0\.02 real SOL/);
      assert.ok(first.output.includes('-Network mainnet update'), first.output);
      assert.equal(first.output.includes(RPC), false);
      assert.doesNotMatch(
        await readFile(join(t.home, 'seller.env'), 'utf8'),
        /GYBLOS_RPC_URL/,
      );

      const refused = await t.run({}, '-Network', 'devnet');
      assert.equal(refused.code, 1, refused.output);
      assert.match(refused.output, /-Network mainnet/);
      assert.match(refused.output, /mainnet seller/);

      await mkdir(join(t.home, 'seller'), { recursive: true });
      await writeFile(join(t.home, 'seller', 'role.json'), '{}\r\n');
      await writeFile(t.log, '');
      const again = await t.run(
        { GYBLOS_RPC_URL: RPC2 },
        '-Network',
        'mainnet',
      );
      assert.equal(again.code, 0, again.output);
      assert.match(again.output, /Continuing the existing mainnet seller home/);
      const rerun = await commandsOf(t.log);
      assert.ok(rerun.includes('seller rpc set'), rerun.join('\n'));
      assert.ok(rerun.includes(`rpc url=${RPC2}`), rerun.join('\n'));
      assert.equal(again.output.includes(RPC2), false);
      assert.doesNotMatch(
        await readFile(join(t.home, 'seller.env'), 'utf8'),
        /GYBLOS_RPC_URL/,
      );
    } finally {
      await t.done();
    }
  },
);
