import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  commandsOf,
  mainnetRoot,
  WINDOWS,
} from './support/install-ps1-harness';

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
