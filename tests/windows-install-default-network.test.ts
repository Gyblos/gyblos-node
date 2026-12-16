import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_USDC, MAINNET_USDC } from '@gyblos/config';

import {
  commandsOf,
  mainnetRoot,
  WINDOWS,
} from './support/install-ps1-harness';

void test(
  'windows: with no -Network a new home installs on mainnet and a devnet home stays on devnet',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const fresh = await mainnetRoot();
    try {
      const first = await fresh.run({});
      assert.equal(first.code, 0, first.output);
      assert.match(
        await readFile(join(fresh.home, 'config.toml'), 'utf8'),
        /^network = "mainnet"$/m,
      );
      assert.ok(
        (await commandsOf(fresh.log)).includes(
          `setup --role seller --mint ${MAINNET_USDC}`,
        ),
      );
      const again = await fresh.run({});
      assert.equal(again.code, 0, again.output);
      assert.match(again.output, /Continuing the existing mainnet seller home/);
    } finally {
      await fresh.done();
    }
    const devnet = await mainnetRoot();
    try {
      assert.equal((await devnet.run({}, '-Network', 'devnet')).code, 0);
      const again = await devnet.run({});
      assert.equal(again.code, 0, again.output);
      assert.match(again.output, /Continuing the existing devnet seller home/);
      assert.match(
        await readFile(join(devnet.home, 'config.toml'), 'utf8'),
        /^network = "devnet"$/m,
      );
      assert.ok(
        !(await commandsOf(devnet.log)).includes(
          `setup --role seller --mint ${MAINNET_USDC}`,
        ),
      );
      assert.ok(
        (await commandsOf(devnet.log)).includes(
          `setup --role seller --mint ${DEVNET_USDC}`,
        ),
      );
    } finally {
      await devnet.done();
    }
  },
);
