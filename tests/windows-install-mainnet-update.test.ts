import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { MAINNET_USDC } from '@gyblos/config';

import {
  commandsOf,
  mainnetRoot,
  WINDOWS,
} from './support/install-ps1-harness';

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
