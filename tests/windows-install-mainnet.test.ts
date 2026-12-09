import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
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

void test('install.ps1 pins the canonical USDC mints and takes -Network devnet|mainnet', () => {
  const source = readFileSync(join(REPOSITORY_ROOT, 'install.ps1'), 'utf8');
  const value = (name: string) =>
    source.match(new RegExp(`^\\$${name} = '([^']+)'$`, 'm'))?.[1];
  assert.equal(value('Mint'), DEVNET_USDC);
  assert.equal(value('MainnetMint'), MAINNET_USDC);
  assert.match(
    source,
    /param\(\[string\]\$Command = '', \[string\]\$Network = ''\)/,
  );
  assert.match(source, /\[-Network devnet\|mainnet\]/);
  assert.match(source, /\$null \| & \$Release seller rpc set/);
  assert.match(source, /' -Network mainnet'/);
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

      const refused = await t.run({});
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

void test(
  'windows mainnet: home network checks both directions, [node]-table scope, partial homes, bad -Network',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const t = await mainnetRoot();
    try {
      const bad = await t.run({}, '-Network', 'testnet');
      assert.equal(bad.code, 1, bad.output);
      assert.match(bad.output, /Unknown network 'testnet'\./);
      assert.match(bad.output, /-Network devnet\|mainnet/);

      assert.equal((await t.run({})).code, 0);
      const mainnetOnDevnet = await t.run({}, '-Network', 'mainnet');
      assert.equal(mainnetOnDevnet.code, 1, mainnetOnDevnet.output);
      assert.match(mainnetOnDevnet.output, /only continues in a seller home/);
      assert.match(mainnetOnDevnet.output, /GYBLOS_HOME/);

      const partial = await mainnetRoot();
      try {
        await mkdir(partial.home, { recursive: true });
        await writeFile(join(partial.home, 'seller.env'), '# mine\r\n');
        const refused = await partial.run({}, '-Network', 'mainnet');
        assert.equal(refused.code, 1, refused.output);
        assert.match(refused.output, /does not reuse or convert/);
        assert.equal(
          await readFile(join(partial.home, 'seller.env'), 'utf8'),
          '# mine\r\n',
        );
      } finally {
        await partial.done();
      }

      const keyOnly = await mainnetRoot();
      try {
        await mkdir(join(keyOnly.home, 'seller'), { recursive: true });
        await writeFile(join(keyOnly.home, 'seller', 'node.key'), 'key\r\n');
        const refused = await keyOnly.run({}, '-Network', 'mainnet');
        assert.equal(refused.code, 1, refused.output);
        assert.match(refused.output, /does not reuse or convert/);
        assert.match(refused.output, /node\.key/);
        assert.deepEqual(await commandsOf(keyOnly.log).catch(() => []), []);
      } finally {
        await keyOnly.done();
      }

      const stray = await mainnetRoot();
      try {
        await mkdir(stray.home, { recursive: true });
        await writeFile(
          join(stray.home, 'config.toml'),
          'version = 1\r\n\r\n[stray]\r\nnetwork = "mainnet"\r\n\r\n[node]\r\nnetwork = "devnet"\r\n',
        );
        const refused = await stray.run({}, '-Network', 'mainnet');
        assert.equal(refused.code, 1, refused.output);
        assert.match(refused.output, /only continues in a seller home/);
        await writeFile(
          join(stray.home, 'config.toml'),
          'version = 1\r\n\r\n[node]\r\nnetwork = "mainnet"\r\n',
        );
        const plain = await stray.run({}, '-Network', 'mainnet');
        assert.equal(plain.code, 0, plain.output);
        assert.match(
          plain.output,
          /Continuing the existing mainnet seller home/,
        );
        await writeFile(
          join(stray.home, 'config.toml'),
          'version = 1\r\n\r\n[ node ]\r\nnetwork = "mainnet"\r\n',
        );
        const spacedHeader = await stray.run({}, '-Network', 'mainnet');
        assert.equal(spacedHeader.code, 0, spacedHeader.output);
        assert.match(
          spacedHeader.output,
          /Continuing the existing mainnet seller home/,
        );
        await writeFile(
          join(stray.home, 'config.toml'),
          'version = 1\r\n\r\n[node] # [x]\r\nnetwork = "mainnet"\r\n',
        );
        const commentedHeader = await stray.run({}, '-Network', 'mainnet');
        assert.equal(commentedHeader.code, 0, commentedHeader.output);
        assert.match(
          commentedHeader.output,
          /Continuing the existing mainnet seller home/,
        );
        await writeFile(
          join(stray.home, 'config.toml'),
          'version = 1\r\n\r\n[NODE]\r\nnetwork = "MAINNET"\r\n',
        );
        const wrongCase = await stray.run({}, '-Network', 'mainnet');
        assert.equal(wrongCase.code, 1, wrongCase.output);
        assert.match(wrongCase.output, /only continues in a seller home/);
      } finally {
        await stray.done();
      }
    } finally {
      await t.done();
    }
  },
);

void test(
  'windows mainnet: an account service for another seller home is refused before anything is touched; the same home is fine',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const t = await mainnetRoot();
    try {
      const taskDir = join(t.account, 'AppData', 'Local', 'Gyblos');
      await mkdir(taskDir, { recursive: true });
      await writeFile(
        join(taskDir, 'seller-service.cmd'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${join(t.root, 'other-home')}" --config "${join(t.root, 'other-home', 'config.toml')}"\r\n`,
      );
      const refused = await t.run({}, '-Network', 'mainnet');
      assert.equal(refused.code, 1, refused.output);
      assert.match(refused.output, /another seller home/);
      assert.equal(
        await readFile(join(taskDir, 'seller-service.cmd'), 'utf8'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${join(t.root, 'other-home')}" --config "${join(t.root, 'other-home', 'config.toml')}"\r\n`,
      );
      assert.deepEqual(await readdir(t.home).catch(() => []), []);
      assert.deepEqual(
        await readdir(
          join(t.account, 'AppData', 'Local', 'Gyblos', 'app'),
        ).catch(() => []),
        [],
      );
      assert.deepEqual(await commandsOf(t.log).catch(() => []), []);

      await writeFile(
        join(taskDir, 'seller-service.cmd'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${t.home}\\" --config "${join(t.home, 'config.toml')}"\r\n`,
      );
      const ok = await t.run({}, '-Network', 'mainnet');
      assert.equal(ok.code, 0, ok.output);
      assert.ok((await commandsOf(t.log)).includes('seller service install'));

      await writeFile(
        join(taskDir, 'seller-service.cmd'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${t.home.replaceAll('\\', '/')}" --config "${join(t.home, 'config.toml').replaceAll('\\', '/')}"\r\n`,
      );
      const forwardSlash = await t.run({}, '-Network', 'mainnet');
      assert.equal(forwardSlash.code, 0, forwardSlash.output);

      const relativeHome = join(t.root, 'relative-home');
      await writeFile(
        join(taskDir, 'seller-service.cmd'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${relativeHome}" --config "${join(relativeHome, 'config.toml')}"\r\n`,
      );
      const relative = await t.run(
        { GYBLOS_HOME: 'relative-home' },
        '-Network',
        'mainnet',
      );
      assert.equal(relative.code, 0, relative.output);

      const otherHome = join(t.root, 'other-home');
      await writeFile(
        join(taskDir, 'seller-service.cmd'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${otherHome}" --config "${join(otherHome, 'config.toml')}"\r\n`,
      );
      const configBefore = await readFile(join(t.home, 'config.toml'), 'utf8');
      const publish = await t.run({}, '-Network', 'mainnet', 'publish');
      assert.equal(publish.code, 1, publish.output);
      assert.match(publish.output, /another seller home/);
      assert.equal(
        await readFile(join(t.home, 'config.toml'), 'utf8'),
        configBefore,
      );
      assert.equal(
        await readFile(join(taskDir, 'seller-service.cmd'), 'utf8'),
        `@echo off\r\n"C:\\Gyblos\\app\\current\\bin\\gyblos.cmd" service-run --home "${otherHome}" --config "${join(otherHome, 'config.toml')}"\r\n`,
      );
    } finally {
      await t.done();
    }
  },
);

void test(
  'windows mainnet: update re-runs the downloaded installer with -Network mainnet',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const t = await mainnetRoot();
    try {
      assert.equal((await t.run({}, '-Network', 'mainnet')).code, 0);
      const body = await readFile(t.script, 'utf8');
      await writeFile(join(t.server.releases, 'install.ps1'), body);
      await writeFile(
        join(t.server.releases, 'install.ps1.sha256'),
        `${createHash('sha256').update(body).digest('hex')}  install.ps1\r\n`,
      );
      await writeFile(
        join(t.server.releases, 'install.ps1.sigstore.json'),
        '{}\r\n',
      );
      await writeFile(t.log, '');
      const update = await t.run(
        { GYBLOS_REQUIRE_SIGNATURE: '0' },
        '-Network',
        'mainnet',
        'update',
      );
      assert.equal(update.code, 0, update.output);
      assert.match(update.output, /already pins the latest release/);
      const commands = await commandsOf(t.log);
      assert.ok(
        commands.includes(`setup --role seller --mint ${MAINNET_USDC}`),
        commands.join('\n'),
      );
      assert.match(
        await readFile(join(t.home, 'config.toml'), 'utf8'),
        /^network = "mainnet"$/m,
      );
    } finally {
      await t.done();
    }
  },
);
