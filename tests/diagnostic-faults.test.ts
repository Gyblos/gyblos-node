// Fault injection at public diagnostic entries: metadata and stalled storage never control the caller.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { PRIVATE_LOG_LIMITS } from '@gyblos/config';
import {
  createDiagnosticLog,
  createDiagnostics,
  type DiagnosticRecord,
} from '@gyblos/runtime/diagnostics';

const CATALOG = {
  component: 'synthetic',
  operation: 'request',
  phases: ['execute'],
  codes: ['FAILED'],
} as const;
void test('metadata generation failure cannot escape diagnostic startup', () => {
  const original = crypto.randomUUID;
  try {
    crypto.randomUUID = () => {
      throw new Error('synthetic entropy failure');
    };
    syncBuiltinESMExports();
    const channel = createDiagnostics({ ...CATALOG, sink: () => {} });
    assert.doesNotThrow(() =>
      channel
        .start()
        .report({ phase: CATALOG.phases[0], code: CATALOG.codes[0] }),
    );
    assert.equal(channel.health().dropped, 1);
    assert.doesNotThrow(() => createDiagnostics(CATALOG).start());
  } finally {
    crypto.randomUUID = original;
    syncBuiltinESMExports();
  }
});
void test(
  'close budget includes a stalled lazy open and closes the file after a late open',
  { timeout: 10000 },
  async () => {
    const root = await fs.mkdtemp(
      join(await fs.realpath(tmpdir()), 'gyb-diagnostic-open-'),
    );
    const directory = join(root, 'diagnostics');
    const original = fs.open;
    let openedFiles = 0;
    let closedFiles = 0;
    let entered: () => void = () => {};
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      if (args[0] === directory) {
        entered();
        await gate;
      }
      const handle = await original(...args);
      if (
        typeof args[0] === 'string' &&
        args[0].startsWith(directory) &&
        args[0].endsWith('.jsonl')
      ) {
        openedFiles++;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          closedFiles++;
          return close();
        };
      }
      return handle;
    };
    syncBuiltinESMExports();
    const log = createDiagnosticLog(directory);
    const channel = createDiagnostics({ ...CATALOG, sink: log.write });
    try {
      channel
        .start()
        .report({ phase: CATALOG.phases[0], code: CATALOG.codes[0] });
      await blocked;
      const closed = log.close();
      const deadline = new AbortController();
      try {
        assert.equal(
          await Promise.race([
            closed.then(() => true),
            delay(PRIVATE_LOG_LIMITS.drainMs * 2, false, {
              signal: deadline.signal,
            }),
          ]),
          true,
        );
      } finally {
        deadline.abort();
      }
      assert.equal(log.health().failed, true);
      assert.equal(log.health().dropped, 1);
    } finally {
      release();
      try {
        await log.close();
        // Keep interception until the late open and close have both completed.
        await log.flush();
        assert.ok(openedFiles > 0);
        assert.equal(closedFiles, openedFiles);
      } finally {
        fs.open = original;
        syncBuiltinESMExports();
        await fs.rm(root, { recursive: true, force: true });
      }
    }
  },
);

void test('chain error metadata is kept only from the catalog and within its numeric bounds', () => {
  const records: DiagnosticRecord[] = [];
  const channel = createDiagnostics({
    ...CATALOG,
    chainErrors: ['instruction_error'],
    sink: (record) => records.push(record),
  });
  const report = (fields: object) =>
    channel.start().report({ phase: 'execute', code: 'FAILED', ...fields });
  report({
    chainError: 'instruction_error',
    instructionIndex: 255,
    programError: 0xffff_ffff,
  });
  report({ chainError: 'free text from a peer' });
  report({ chainError: 'not_in_catalog' });
  report({ chainError: 'instruction_error', instructionIndex: 256 });
  report({ chainError: 'instruction_error', programError: 2 ** 32 });
  report({ chainError: 'instruction_error', instructionIndex: -1 });
  assert.equal(records.length, 1);
  assert.deepEqual(
    {
      chainError: records[0]!.chainError,
      instructionIndex: records[0]!.instructionIndex,
      programError: records[0]!.programError,
    },
    {
      chainError: 'instruction_error',
      instructionIndex: 255,
      programError: 0xffff_ffff,
    },
  );
  assert.equal(channel.health().dropped, 5);
});
