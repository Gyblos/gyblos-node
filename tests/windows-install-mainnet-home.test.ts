import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  commandsOf,
  mainnetRoot,
  WINDOWS,
} from './support/install-ps1-harness';

void test(
  'windows mainnet: home network checks both directions, [node]-table scope, partial homes, bad -Network',
  { skip: !WINDOWS, timeout: 300_000 },
  async () => {
    const t = await mainnetRoot();
    try {
      const bad = await t.run({}, '-Network', 'testnet');
      assert.equal(bad.code, 1, bad.output);
      assert.match(bad.output, /Unknown network 'testnet'\./);
      assert.match(bad.output, /-Network mainnet\|devnet/);

      assert.equal((await t.run({}, '-Network', 'devnet')).code, 0);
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
