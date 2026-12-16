// Owns what `gyblos seller init` refuses: values the parser or startup's offer rules reject, missing or
// malformed values, symlinks and directories at the target, unwritable locations, and its flags on other
// commands. Every refusal exits 1 and writes nothing. Offline; temporary directories only.
import assert from 'node:assert/strict';
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_RPC_URL, DEVNET_USDC } from '@gyblos/config';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { runCli } from '@gyblos/node-app/cli';
import { writeConfigFile } from '@gyblos/node-app/init-file';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';

import { inDirectory, INIT, run } from './support/init-fixture';

void test('seller init: never writes through a symlink or over a directory, even with --force', () =>
  inDirectory(async (directory) => {
    const target = join(directory, 'target.txt');
    await writeFile(target, 'untouched\n');
    await symlink(target, join(directory, 'config.toml'));
    const result = await run(directory, ['--force']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /INIT_UNSAFE_PATH/);
    assert.equal(await readFile(target, 'utf8'), 'untouched\n');
    assert.ok((await lstat(join(directory, 'config.toml'))).isSymbolicLink());

    await mkdir(join(directory, 'folder.toml'));
    const nested = await run(directory, ['--force'], {
      env: { GYBLOS_CONFIG: 'folder.toml' },
    });
    assert.equal(nested.code, 1);
    assert.match(nested.stderr, /INIT_UNSAFE_PATH/);
  }));

void test('seller init: --force does not change a devnet home to mainnet without --network, and says so in JSON', () =>
  inDirectory(async (directory) => {
    const path = join(directory, 'config.toml');
    assert.equal((await run(directory, ['--network', 'devnet'])).code, 0);
    const before = await readFile(path, 'utf8');
    const refused = await run(directory, ['--force', '--json']);
    assert.equal(refused.code, 1, refused.output);
    assert.match(refused.stdout, /"code":\s*"INIT_NETWORK_CHANGE"/);
    assert.equal(await readFile(path, 'utf8'), before);
    assert.deepEqual(await readdir(directory), ['config.toml']);
  }));

void test('seller init: an unknown --network value is refused and writes nothing', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, ['--network', 'testnet']);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /INIT_INVALID_NETWORK/);
    assert.deepEqual(await readdir(directory), []);
  }));

function sellerRoleJson(mint: string) {
  return JSON.stringify({
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    role: 'seller',
    rpcUrl: DEVNET_RPC_URL,
    mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: 'cd'.repeat(32),
    owner: '11111111111111111111111111111111',
  });
}

void test('seller init: a home whose seller role is on devnet stops without --network and writes no config', () =>
  inDirectory(async (directory) => {
    const home = join(directory, 'home');
    await mkdir(join(home, 'seller'), { recursive: true, mode: 0o700 });
    await writeFile(
      join(home, 'seller', 'role.json'),
      sellerRoleJson(DEVNET_USDC),
    );
    const env = { GYBLOS_HOME: home };
    const refused = await run(directory, ['--json'], { env });
    assert.equal(refused.code, 1, refused.output);
    assert.match(refused.stdout, /"code":\s*"INIT_NETWORK_CHANGE"/);
    await assert.rejects(lstat(join(directory, 'config.toml')), {
      code: 'ENOENT',
    });
    const explicit = await run(directory, ['--json', '--network', 'devnet'], {
      env,
    });
    assert.equal(explicit.code, 0, explicit.output);
    assert.match(
      await readFile(join(directory, 'config.toml'), 'utf8'),
      /^network = "devnet"$/m,
    );
  }));

void test('seller init: --force does not replace a config.toml whose network it cannot read, without --network', () =>
  inDirectory(async (directory) => {
    const path = join(directory, 'config.toml');
    await writeFile(path, 'kept\n');
    const refused = await run(directory, ['--force', '--json']);
    assert.equal(refused.code, 1, refused.output);
    assert.match(refused.stdout, /"code":\s*"INIT_NETWORK_CHANGE"/);
    assert.equal(await readFile(path, 'utf8'), 'kept\n');
  }));

void test('seller init: values node:start would refuse write nothing and print the reason', () =>
  inDirectory(async (directory) => {
    const remote = ['--model', 'x/y', '--context-tokens', '8192'];
    for (const [args, reason] of [
      [['--url', 'http://engine.example.com:11434'], 'INSECURE_URL'],
      [['--url', 'not a url'], 'INVALID_URL'],
      [['--model', 'bad"model\u0000'], undefined],
      // Startup's own offer rules, beyond the file format.
      [['--model', 'llama3.2:1b'], 'SELLER_OFFER_MODEL_UNSUPPORTED'],
      [['--url', 'http://localhost:11435'], 'SELLER_OFFER_ENGINE_UNSUPPORTED'],
      [
        [
          '--engine',
          'anthropic',
          '--url',
          'https://api.anthropic.com/v1',
          ...remote,
        ],
        'SELLER_OFFER_ENGINE_UNSUPPORTED',
      ],
      [
        ['--engine', 'anthropic', '--api-key-env', 'none', ...remote],
        undefined,
      ],
      [
        [
          '--engine',
          'openai',
          '--api-key-env',
          'GYBLOS_RELAY_TOKEN',
          ...remote,
        ],
        'SELLER_OFFER_API_KEY_UNSAFE',
      ],
    ] as const) {
      const result = await run(directory, [...args]);
      const label = `${args.join(' ')}: ${result.output}`;
      assert.equal(result.code, 1, label);
      assert.match(result.stderr, /INIT_CONFIG_INVALID: /, label);
      if (reason)
        assert.match(
          result.stderr,
          new RegExp(`^  ${reason.replace(/[[\].]/g, '\\$&')}`, 'm'),
          label,
        );
      assert.doesNotMatch(result.stdout, /Put /, label);
      assert.deepEqual(await readdir(directory), [], label);
    }
  }));

void test('seller init: a directory that cannot be written reports INIT_WRITE_FAILED and leaves nothing', () =>
  inDirectory(async (directory) => {
    const result = await run(directory, [], {
      env: { GYBLOS_CONFIG: 'missing/config.toml' },
    });
    assert.equal(result.code, 1);
    assert.match(result.stderr, /^INIT_WRITE_FAILED: /);
    assert.deepEqual(await readdir(directory), []);
  }));

void test('seller init: missing, unknown or non-numeric values stop before writing', () =>
  inDirectory(async (directory) => {
    for (const [args, code, flag] of [
      [
        ['--engine', 'openai', '--model', 'x/y'],
        'INIT_MISSING_VALUE',
        '--context-tokens',
      ],
      [['--engine', 'anthropic'], 'INIT_MISSING_VALUE', '--model'],
      [['--engine', 'vllm'], 'INIT_INVALID_ENGINE', '--engine'],
      [['--daily-cap', '0'], 'INIT_INVALID_NUMBER', '--daily-cap'],
      [['--per-buyer-cap', '5e3'], 'INIT_INVALID_NUMBER', '--per-buyer-cap'],
      [
        ['--engine', 'openai', '--model', 'x/y', '--context-tokens', '1.5'],
        'INIT_INVALID_NUMBER',
        '--context-tokens',
      ],
    ] as const) {
      const result = await run(directory, [...args]);
      assert.equal(result.code, 1, args.join(' '));
      assert.match(result.stderr, new RegExp(`${code} ${flag}:`));
      assert.deepEqual(await readdir(directory), []);
    }
  }));

void test('seller init: its flags are refused on other commands, and other flags on init', async () => {
  for (const args of [
    ['doctor', '--force'],
    ['config', 'validate', '--engine', 'ollama'],
    ['seller', 'service', 'install', '--publish'],
    [...INIT, '--online'],
    [...INIT, '--config', 'x.toml'],
    [...INIT, '--dry-run'],
    [...INIT, 'extra'],
  ]) {
    let stderr = '';
    const code = await runCli(args, {
      env: {},
      cwd: '/nonexistent',
      stdout: () => undefined,
      stderr: (text) => {
        stderr += text;
      },
    });
    assert.equal(code, 1, args.join(' '));
    assert.match(stderr, /^Usage:/, args.join(' '));
  }
});

void test('seller init: where hard links are unsupported it creates the file in place, still never over one', () =>
  inDirectory(async (directory) => {
    const path = join(directory, 'config.toml');
    const unsupported = async () => {
      throw Object.assign(new Error('link'), { code: 'ENOTSUP' });
    };
    await writeConfigFile(path, 'version = 1\n', false, unsupported);
    assert.equal(await readFile(path, 'utf8'), 'version = 1\n');
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(directory), ['config.toml']);
    await assert.rejects(
      writeConfigFile(path, 'replaced\n', false, unsupported),
      { message: 'INIT_FILE_EXISTS' },
    );
    assert.equal(await readFile(path, 'utf8'), 'version = 1\n');
    const broken = async () => {
      throw Object.assign(new Error('link'), { code: 'EIO' });
    };
    await rm(path);
    await assert.rejects(writeConfigFile(path, 'x\n', false, broken), {
      message: 'INIT_WRITE_FAILED',
    });
    assert.deepEqual(await readdir(directory), []);
  }));
