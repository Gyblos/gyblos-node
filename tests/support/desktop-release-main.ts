import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { app, utilityProcess } from 'electron';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { BUYER_SIDECAR, BUYER_SIDECAR_EXIT } from '@gyblos/protocol/buyer-api';

function archive(path: string, prior: boolean) {
  const root = join(path, 'Contents/Resources/app.asar');
  const manifest: unknown = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  assert.ok(manifest && typeof manifest === 'object' && 'version' in manifest);
  assert.equal(manifest.version, prior ? '0.1.0-beta.21' : '0.1.0-beta.22');
  return join(root, 'buyer-service.cjs');
}

async function run(file: string, args: string[], expected = 0) {
  const child = utilityProcess.fork(file, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const timeout = setTimeout(() => child.kill(), 30000);
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    if (output.length < 4096) output += chunk.toString('utf8');
  });
  try {
    const [[code]] = await Promise.all([
      once(child, 'exit'),
      child.stdout && once(child.stdout, 'end'),
    ]);
    assert.equal(code, expected, args[0] + ' exit code');
    return output;
  } finally {
    clearTimeout(timeout);
  }
}

async function compare() {
  app.dock?.hide();
  const [previous, current, order, state] = process.argv.slice(2);
  assert.ok(previous && current && previous !== current);
  const programs = [archive(previous, true), archive(current, false)];
  if (order === 'candidate') programs.reverse();
  const [left, right] = programs;
  assert.ok(left && right);
  const lower = JSON.stringify({
    automatic: true,
    depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
  });
  const expected =
    state === 'empty' || state === 'closed'
      ? 0
      : BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT;
  await run(left, [BUYER_SIDECAR.SET_MAX_CHANNELS, '3']);
  const options: unknown = JSON.parse(
    await run(right, [BUYER_SIDECAR.CHANNEL_SETTINGS]),
  );
  assert.ok(options && typeof options === 'object' && 'maxChannels' in options);
  assert.equal(options.maxChannels, 3);
  for (const worker of [right, left]) {
    await run(worker, [BUYER_SIDECAR.SET_CHANNELS, lower], expected);
    const observed: unknown = JSON.parse(
      await run(worker, [BUYER_SIDECAR.CHANNEL_SETTINGS]),
    );
    assert.deepEqual(observed, options);
  }
}

void app
  .whenReady()
  .then(compare)
  .then(
    () => app.exit(0),
    (error: unknown) =>
      app.exit(error instanceof assert.AssertionError ? 2 : 1),
  );
