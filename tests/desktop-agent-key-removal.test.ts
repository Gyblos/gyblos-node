import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { desktopAgentPaths } from '@gyblos/config/home-desktop';
import {
  USDC_AGENT_ERRORS,
  USDC_API_ACTION,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
  USDC_API_DIAGNOSTICS,
} from '@gyblos/desktop/usdc-api-model';
import { AGENT_TOOLS } from '@gyblos/node/agent-setup';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import {
  createKey,
  desktopAgentFixture,
  secretOf,
} from './support/desktop-agent';

void test("connecting a key to a tool reports one remove record when the tool's previous key file cannot be removed", async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await desktopAgentFixture({
    sink: (record) => records.push(record),
  });
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  const previous = paths.key(AGENT_TOOLS.OPENCODE, f.id);
  await rm(previous);
  await mkdir(previous);
  const second = await createKey(f, 'Second synthetic key');
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.OPENCODE,
    second,
  );
  assert.equal(connected.error, null);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.ok(record);
  assert.equal(record.component, USDC_API_DIAGNOSTICS.component);
  assert.equal(record.operation, USDC_API_DIAGNOSTICS.operation);
  assert.equal(record.phase, USDC_API_DIAGNOSTIC_PHASES.REMOVE);
  assert.equal(record.code, USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED);
});

void test('revoking a key also removes a leftover temporary copy of its key file', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const leftover = join(paths.directory, `${f.id}.key.${randomUUID()}.tmp`);
  await writeFile(leftover, await secretOf(f), { mode: 0o600 });
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  assert.deepEqual(await readdir(paths.directory), []);
});

void test('a key whose only copy is a temporary file left by a crash is refused, not connected from that copy', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const secret = await secretOf(f);
  await rm(paths.stored(f.id));
  await writeFile(`${paths.stored(f.id)}.${randomUUID()}.tmp`, secret, {
    mode: 0o600,
  });
  const restarted = f.restart();
  t.after(() => restarted.close());
  const refused = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CODEX,
    f.id,
    restarted,
  );
  assert.equal(refused.error, USDC_AGENT_ERRORS.KEY_MISSING);
  assert.equal(refused.setup, undefined);
});

void test('connecting a key removes a leftover temporary copy of the tool file it replaces', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  const leftover = `${paths.key(AGENT_TOOLS.OPENCODE, f.id)}.${randomUUID()}.tmp`;
  await writeFile(leftover, await secretOf(f), { mode: 0o600 });
  const second = await createKey(f, 'Second synthetic key');
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.OPENCODE,
    second,
  );
  assert.equal(connected.error, null);
  await assert.rejects(stat(leftover));
});

void test('revoking a key keeps a leftover temporary copy of another key', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const live = await createKey(f, 'Live synthetic key');
  const liveCopy = `${paths.stored(live)}.${randomUUID()}.tmp`;
  await writeFile(liveCopy, 'synthetic', { mode: 0o600 });
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  await stat(liveCopy);
});
