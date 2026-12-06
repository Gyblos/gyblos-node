// Owns install.ps1 on real Windows (skipped elsewhere), against a local release server, a fake Ollama on
// 127.0.0.1:11434 and a fake packaged seller whose gyblos.cmd records its commands: a pinned release is
// downloaded, checked and unpacked into %LOCALAPPDATA%\Gyblos behind an app\current junction; the home is
// readable only by this account; config.toml and seller.env are written once, without a byte order mark
// and without printing the relay token; setup, tokenizer, doctor (with seller.env) and the service run in
// order; a checksum mismatch changes nothing; and `publish` turns publishing on and restarts the service.
import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ACL_VERDICTS, pathsArePrivate } from '@gyblos/runtime/windows-acl';

import {
  commandsOf,
  FEE_PAYER,
  fixture,
  NAME,
  OWNER,
  pinned,
  ps1,
  ps1Env,
  run,
  TOKEN,
  WINDOWS,
} from './support/install-ps1-harness';

void test(
  'windows: install.ps1 installs a pinned release, writes the home once and starts the service',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'gyblos-ps1-')));
    const server = await fixture(root);
    try {
      const account = join(root, 'account');
      const local = join(account, 'AppData', 'Local');
      await mkdir(local, { recursive: true });
      const log = join(root, 'commands.log');
      const installer = (script: string, ...args: string[]) =>
        ps1(
          script,
          ps1Env(account, local, server.url, server.ollamaUrl, log),
          root,
          ...args,
        );

      // A home made by hand that every user can read: the installer restricts it before seller.env.
      const home = join(account, '.gyblos');
      await mkdir(home, { recursive: true });
      await run(
        join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe'),
        [home, '/grant', '*S-1-5-32-545:(OI)(CI)R'],
      );
      assert.equal(await pathsArePrivate([home]), ACL_VERDICTS.EXPOSED);

      const wrong = await installer(await pinned(root, 'a'.repeat(64)));
      assert.equal(wrong.code, 1, wrong.output);
      assert.match(wrong.output, /does not match the checksum/);
      assert.deepEqual(
        await readdir(join(local, 'Gyblos', 'app')).catch(() => []),
        [],
      );

      const script = await pinned(root, server.sha);
      const first = await installer(script);
      assert.equal(first.code, 0, first.output);
      assert.ok(!first.output.includes(TOKEN));
      assert.match(first.output, new RegExp(`owner\\s+${OWNER}`));
      assert.match(first.output, /Next steps, to start selling/);
      assert.match(
        first.output,
        new RegExp(
          `first send about 0\\.05 devnet SOL to the fee payer ${FEE_PAYER}`,
        ),
      );
      assert.equal(
        await pathsArePrivate([home, join(home, 'seller.env')]),
        ACL_VERDICTS.PRIVATE,
      );
      const config = await readFile(join(home, 'config.toml'));
      assert.notEqual(config[0], 0xef);
      assert.match(config.toString(), /^publish = false$/m);
      assert.ok(!config.toString().includes('\r'));
      assert.equal(
        await readFile(join(home, 'seller.env'), 'utf8'),
        `GYBLOS_RELAY_TOKEN=${TOKEN}\n`,
      );
      const app = join(local, 'Gyblos', 'app');
      assert.ok((await readdir(app)).includes(NAME));
      await readFile(join(app, 'current', 'bin', 'gyblos.cmd'));
      assert.match(
        await readFile(join(local, 'Gyblos', 'bin', 'gyblos.cmd'), 'utf8'),
        /app\\current\\bin\\gyblos\.cmd" %\*/,
      );
      const commands = (await readFile(log, 'utf8'))
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.trim());
      assert.deepEqual(commands, [
        `setup --role seller --mint ${OWNER}`,
        'tokenizer',
        'doctor',
        'seller service uninstall',
        'seller service install',
      ]);

      // A rerun keeps the files and the release; publish turns it on and restarts the service.
      const again = await installer(script);
      assert.equal(again.code, 0, again.output);
      assert.match(again.output, /Kept existing .*config\.toml/);
      await writeFile(log, '');
      const publish = await installer(script, 'publish');
      assert.equal(publish.code, 0, publish.output);
      assert.match(
        await readFile(join(home, 'config.toml'), 'utf8'),
        /^publish = true$/m,
      );
      assert.deepEqual(
        (await readFile(log, 'utf8'))
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => line.trim().replace(/ --config .*/, ' --config')),
        [
          'config validate --config',
          'seller service uninstall',
          'seller service install',
        ],
      );
    } finally {
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);
