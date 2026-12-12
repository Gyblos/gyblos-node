import assert from 'node:assert/strict';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  AGENT_SETUP,
  AGENT_SETUP_DIAGNOSTICS,
  AGENT_TOOLS,
  agentFilePath,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import {
  ENDPOINT,
  OTHER_ENDPOINT,
  restoreMocks,
} from './support/agent-writer-mocks';

const CANARY = 'diagnostic-canary-must-not-leak';

function recorder() {
  const records: DiagnosticRecord[] = [];
  return { records, sink: (record: DiagnosticRecord) => records.push(record) };
}

function cleanupRecords(records: DiagnosticRecord[]) {
  return records.filter(
    (record) =>
      record.component === AGENT_SETUP_DIAGNOSTICS.component &&
      record.operation === AGENT_SETUP_DIAGNOSTICS.operation &&
      record.code === AGENT_SETUP_DIAGNOSTICS.codes.CLEANUP_FAILED,
  );
}

function assertNoLeak(records: DiagnosticRecord[], home: string) {
  const text = JSON.stringify(records);
  for (const secret of [CANARY, home, ENDPOINT.origin])
    assert.ok(!text.includes(secret));
}

void test('a backup that cannot be removed after its write fails is recorded by phase, without its error text', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-diag-backup-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const backup = `${path}${AGENT_SETUP.backupSuffix}`;
  const originalWrite = promises.writeFile;
  const originalRemove = promises.rm;
  t.mock.method(
    promises,
    'writeFile',
    async (...args: Parameters<typeof originalWrite>) => {
      if (args[0] === backup)
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      return originalWrite(...args);
    },
  );
  t.mock.method(
    promises,
    'rm',
    async (...args: Parameters<typeof originalRemove>) => {
      if (args[0] === backup) throw new Error(CANARY);
      return originalRemove(...args);
    },
  );
  syncBuiltinESMExports();
  const { records, sink } = recorder();
  try {
    await assert.rejects(
      writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home, {}, sink),
      { code: 'ENOSPC' },
    );
  } finally {
    restoreMocks(t);
  }
  const found = cleanupRecords(records);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.phase, AGENT_SETUP_DIAGNOSTICS.phases.BACKUP);
  assert.equal(found[0]?.level, 'warn');
  assert.equal(found[0]?.outcome, DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE);
  assertNoLeak(records, home);
});

void test('a temporary file that cannot be removed after a failed replacement is recorded by phase', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-diag-temp-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const originalRename = promises.rename;
  const originalRemove = promises.rm;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (String(args[0]).endsWith('.tmp'))
        throw Object.assign(new Error('io'), { code: 'EIO' });
      return originalRename(...args);
    },
  );
  t.mock.method(
    promises,
    'rm',
    async (...args: Parameters<typeof originalRemove>) => {
      if (String(args[0]).endsWith('.tmp')) throw new Error(CANARY);
      return originalRemove(...args);
    },
  );
  syncBuiltinESMExports();
  const { records, sink } = recorder();
  try {
    await assert.rejects(
      writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home, {}, sink),
      { code: 'EIO' },
    );
  } finally {
    restoreMocks(t);
  }
  const found = cleanupRecords(records);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.phase, AGENT_SETUP_DIAGNOSTICS.phases.TEMPORARY);
  assert.equal(found[0]?.outcome, DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE);
  assertNoLeak(records, home);
});

void test('a lock released after a successful write is recorded by phase and does not fail the write', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-diag-lock-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const before = await promises.readFile(path, 'utf8');
  const lock = join(dirname(path), AGENT_SETUP.writeLock);
  const originalRead = promises.readFile;
  let removed = false;
  t.mock.method(
    promises,
    'readFile',
    async (...args: Parameters<typeof originalRead>) => {
      const snapshot = await originalRead(...args);
      if (args[0] === path && !removed) {
        removed = true;
        await promises.rm(lock, { force: true });
      }
      return snapshot;
    },
  );
  syncBuiltinESMExports();
  const { records, sink } = recorder();
  let result: Awaited<ReturnType<typeof writeAgentFile>> | undefined;
  try {
    result = await writeAgentFile(
      AGENT_TOOLS.PI,
      OTHER_ENDPOINT,
      home,
      {},
      sink,
    );
  } finally {
    restoreMocks(t);
  }
  assert.equal(result?.path, path);
  assert.notEqual(await promises.readFile(path, 'utf8'), before);
  const found = cleanupRecords(records);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.phase, AGENT_SETUP_DIAGNOSTICS.phases.LOCK);
  assert.equal(found[0]?.outcome, DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE);
  assertNoLeak(records, home);
});

void test('a diagnostic sink that throws never changes the primary write failure', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-diag-sink-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const backup = `${path}${AGENT_SETUP.backupSuffix}`;
  const originalWrite = promises.writeFile;
  const originalRemove = promises.rm;
  t.mock.method(
    promises,
    'writeFile',
    async (...args: Parameters<typeof originalWrite>) => {
      if (args[0] === backup)
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      return originalWrite(...args);
    },
  );
  t.mock.method(
    promises,
    'rm',
    async (...args: Parameters<typeof originalRemove>) => {
      if (args[0] === backup) throw new Error(CANARY);
      return originalRemove(...args);
    },
  );
  syncBuiltinESMExports();
  let calls = 0;
  try {
    await assert.rejects(
      writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home, {}, () => {
        calls++;
        throw new Error(CANARY);
      }),
      { code: 'ENOSPC' },
    );
  } finally {
    restoreMocks(t);
  }
  assert.equal(calls, 1);
});
