// Disposable-session cleanup must never strand Electron in an error dialog.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { DESKTOP } from '@gyblos/desktop/probe-model';
import { cleanupDesktopSession } from '@gyblos/desktop/session-cleanup';

function locked(code: string) {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

void test('desktop session cleanup removes its disposable directory', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gyblos-session-cleanup-'));
  try {
    writeFileSync(join(directory, 'synthetic-cache'), 'synthetic');
    let reports = 0;
    assert.equal(
      cleanupDesktopSession(directory, () => {
        reports += 1;
      }),
      true,
    );
    assert.equal(existsSync(directory), false);
    assert.equal(reports, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('a racing Chromium session cleanup failure is reported without interrupting quit', () => {
  let reports = 0;
  const failure = Object.assign(new Error('synthetic private path'), {
    code: 'ENOTEMPTY',
  });
  const cleaned = cleanupDesktopSession(
    'unused-synthetic-path',
    () => {
      reports += 1;
    },
    () => {
      throw failure;
    },
  );
  assert.equal(cleaned, false);
  assert.equal(reports, 1);
});

void test('a session still locked after every attempt is reported after a bounded number of top-level attempts', () => {
  const calls: unknown[] = [];
  const pauses: number[] = [];
  let reports = 0;
  const cleaned = cleanupDesktopSession(
    'unused-synthetic-path',
    () => {
      reports += 1;
    },
    (_path, options) => {
      calls.push(options);
      throw locked('EBUSY');
    },
    (ms) => {
      pauses.push(ms);
    },
  );
  assert.equal(cleaned, false);
  assert.equal(reports, 1);
  assert.deepEqual(
    calls,
    Array.from({ length: DESKTOP.SESSION_CLEANUP_ATTEMPTS }, () => ({
      recursive: true,
      force: true,
      retryDelay: 0,
    })),
  );
  assert.deepEqual(
    pauses,
    Array.from(
      { length: DESKTOP.SESSION_CLEANUP_ATTEMPTS - 1 },
      () => DESKTOP.SESSION_CLEANUP_RETRY_MS,
    ),
  );
});

void test('each Windows lock code retries until the lock clears', () => {
  for (const code of ['EBUSY', 'EPERM', 'ENOTEMPTY']) {
    let calls = 0;
    let pauses = 0;
    let reports = 0;
    const cleaned = cleanupDesktopSession(
      'unused-synthetic-path',
      () => {
        reports += 1;
      },
      () => {
        calls += 1;
        if (calls < 2) throw locked(code);
      },
      () => {
        pauses += 1;
      },
    );
    assert.equal(cleaned, true, code);
    assert.equal(calls, 2, code);
    assert.equal(pauses, 1, code);
    assert.equal(reports, 0, code);
  }
});

void test('a session cleanup error that is not a lock is reported without another attempt', () => {
  let calls = 0;
  let pauses = 0;
  let reports = 0;
  const cleaned = cleanupDesktopSession(
    'unused-synthetic-path',
    () => {
      reports += 1;
    },
    () => {
      calls += 1;
      throw locked('EACCES');
    },
    () => {
      pauses += 1;
    },
  );
  assert.equal(cleaned, false);
  assert.equal(calls, 1);
  assert.equal(pauses, 0);
  assert.equal(reports, 1);
});

void test('a session cleanup pause that fails is reported without interrupting quit', () => {
  let reports = 0;
  const cleaned = cleanupDesktopSession(
    'unused-synthetic-path',
    () => {
      reports += 1;
    },
    () => {
      throw locked('EBUSY');
    },
    () => {
      throw new Error('synthetic pause failure');
    },
  );
  assert.equal(cleaned, false);
  assert.equal(reports, 1);
});
