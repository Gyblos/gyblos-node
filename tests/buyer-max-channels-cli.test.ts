import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import test from 'node:test';

import { setBuyerMaxChannels } from '@gyblos/buyer/auto-settings';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';

void test('the max-channels command stores 1 to 16 and refuses anything else without rewriting the file', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const read = () =>
    readBuyerConfig<ReturnType<typeof buildBuyerInit>>(fixture.path);
  const before = await read();
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/node/src/bin.ts',
        'buyer',
        'max-channels',
        ...args,
      ],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
  const saved = run('3');
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /Most channels open at once saved/);
  assert.deepEqual(await read(), {
    ...before,
    session: { ...before.session, maxChannels: 3 },
  });
  assert.match(await readFile(fixture.path, 'utf8'), /max_channels = 3/);
  const text = await readFile(fixture.path, 'utf8');
  for (const args of [['0'], ['17'], ['2.5'], ['x'], [], ['3', '4']]) {
    const refused = run(...args);
    assert.notEqual(refused.status, 0, args.join(' '));
    assert.match(refused.stderr, /max-channels <1-16>/);
  }
  assert.equal(await readFile(fixture.path, 'utf8'), text);
  await setBuyerMaxChannels(fixture.environment, 16);
  const session = (
    await readBuyerConfig<{ session: Record<string, unknown> }>(fixture.path)
  ).session;
  assert.equal(session.maxChannels, 16);
});
