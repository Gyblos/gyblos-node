import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { RUN_MODES } from '@gyblos/config';
import { updateNotice } from '@gyblos/node-app/cli-update';

import {
  daemonReady,
  installUnit,
  status,
  system,
  withHome,
} from './support/status-fixture';

const latest = (body: unknown) => ({
  fetch: async () => new Response(JSON.stringify(body), { status: 200 }),
});

void test('updateNotice adds the network flag to the update command on a mainnet home', async () => {
  const answer = latest({ tag_name: 'v0.1.0-beta.6' });
  const notice = (
    platform: NodeJS.Platform,
    network?: Promise<'mainnet' | 'devnet' | undefined>,
  ) =>
    updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      answer.fetch,
      RUN_MODES.PACKAGED,
      platform,
      network,
    );
  assert.match(
    (await notice('linux', Promise.resolve('mainnet'))) ?? '',
    /`sh install\.sh --network mainnet update`/,
  );
  assert.match(
    (await notice('win32', Promise.resolve('mainnet'))) ?? '',
    /-File install\.ps1 -Network mainnet update`/,
  );
  for (const network of [undefined, Promise.resolve('devnet' as const)]) {
    const text = (await notice('win32', network)) ?? '';
    assert.match(text, /-File install\.ps1 update`/, String(network));
    assert.doesNotMatch(text, /Network mainnet/);
  }
});

void test('seller status on a mainnet packaged home suggests updating with --network mainnet', () =>
  withHome(async (home) => {
    await writeFile(
      join(home.home, 'config.toml'),
      'version = 1\n\n[node]\nnetwork = "mainnet"\n',
    );
    await daemonReady(home);
    await installUnit(home);
    const answer = latest({ tag_name: 'v0.1.0-beta.7' });
    const released = await status(
      home,
      system(home, { fetch: answer.fetch }),
      [],
      { GYBLOS_VERSION: '0.1.0-beta.6', GYBLOS_PACKAGED: '1' },
    );
    assert.match(
      released.stdout,
      /run `sh install\.sh --network mainnet update` where you installed the seller/,
    );
  }));
