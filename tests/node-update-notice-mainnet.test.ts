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

void test('updateNotice adds the network flag to the image update command on a mainnet home', async () => {
  const answer = latest({ tag_name: 'v0.1.0-beta.6' });
  const notice = (network?: Promise<'mainnet' | 'devnet' | undefined>) =>
    updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      answer.fetch,
      RUN_MODES.CONTAINER,
      'linux',
      network,
    );
  assert.match(
    (await notice(Promise.resolve('mainnet'))) ?? '',
    /`sh install\.sh --network mainnet update`/,
  );
  for (const network of [undefined, Promise.resolve('devnet' as const)]) {
    const text = (await notice(network)) ?? '';
    assert.match(text, /`sh install\.sh update`/, String(network));
    assert.doesNotMatch(text, /network mainnet/);
  }
});

void test('seller status on a mainnet packaged home suggests gyblos seller update, which keeps the network', () =>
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
    assert.match(released.stdout, /Update: .*; run `gyblos seller update`\.\n/);
  }));
