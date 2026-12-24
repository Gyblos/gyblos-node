import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  inspectSellerSequence,
  openSellerSequence,
} from '@gyblos/node/public-sequence';

const CHILD = fileURLToPath(
  new URL('./support/sequence-child.ts', import.meta.url),
);
const ATTEMPTS = 5;

void test(
  'a seller stopped while it reserves a public number still stops at once and can start again',
  {
    timeout: 60_000,
    skip:
      process.platform === 'win32' &&
      'Windows ends the process without a signal',
  },
  async () => {
    const root = await mkdtemp(
      join(await realpath(tmpdir()), 'seller-sequence-signal-'),
    );
    const options = {
      environment: { GYBLOS_HOME: root },
      nodeId: '1'.repeat(64),
    };
    try {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++)
        for (const stop of ['SIGINT', 'SIGTERM'] as const) {
          const child = spawn(process.execPath, ['--import', 'tsx', CHILD], {
            env: { ...process.env, ...options.environment },
            stdio: ['ignore', 'pipe', 'inherit'],
          });
          const exited = once(child, 'exit');
          try {
            await once(child.stdout, 'data');
            child.kill(stop);
            assert.deepEqual(await exited, [null, stop]);
          } finally {
            child.kill('SIGKILL');
          }
          assert.deepEqual(await inspectSellerSequence(options), {
            lockBlocked: false,
          });
          const again = await openSellerSequence(options);
          assert.ok((await again.next()) > 0);
        }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
