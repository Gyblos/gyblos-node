import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { desktopAgentPaths } from '@gyblos/config/home-desktop';
import {
  USDC_AGENT_ERRORS,
  USDC_API_ACTION,
  USDC_API_DIAGNOSTIC_CODE_LEVELS,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
  USDC_API_DIAGNOSTICS,
} from '@gyblos/desktop/usdc-api-model';
import { AGENT_TOOLS } from '@gyblos/node/agent-setup';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { paymentPathsArePrivate } from '@gyblos/runtime/windows-acl';

import {
  createKey,
  desktopAgentFixture,
  secretOf,
} from './support/desktop-agent';

const POSIX = process.platform !== 'win32';

void test('creating a key writes its private key file at once, owner-only, holding only the secret', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const keyFile = paths.stored(f.id);
  const secret = await secretOf(f);
  assert.equal(await readFile(keyFile, 'utf8'), secret);
  const status = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(JSON.stringify(status).includes(secret), false);
  if (POSIX) {
    assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
    assert.equal((await stat(paths.directory)).mode & 0o777, 0o700);
  } else
    assert.equal(
      await paymentPathsArePrivate([paths.directory, keyFile]),
      true,
    );
  assert.deepEqual(await readdir(paths.directory), [`${f.id}.key`]);
});

void test('revoking a key deletes the key file written when it was created', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const keyFile = desktopAgentPaths(f.files.profile).stored(f.id);
  await stat(keyFile);
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  await assert.rejects(stat(keyFile));
});

void test('a key whose file cannot be saved at creation is saved by Connect, not by a status refresh, and never leaks the secret', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const output: string[] = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const)
    t.mock.method(console, name, (...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Blocked key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  assert.equal(created.error, null);
  assert.equal(created.keyFileUnsaved, true);
  assert.equal(created.copyable.includes(id), true);
  await f.run(USDC_API_ACTION.COPY_KEY, undefined, id);
  const secret = f.copied.at(-1) ?? '';
  assert.match(secret, /^gyb_[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(created).includes(secret), false);
  assert.equal(output.join('\n').includes(secret), false);
  const blocked = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(blocked.error, null);
  assert.equal(blocked.keyFileUnsaved, true);
  await rm(paths.directory);
  const polled = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(polled.error, null);
  assert.equal(polled.keyFileUnsaved, true);
  await assert.rejects(stat(paths.stored(id)));
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.PI,
    id,
  );
  assert.equal(connected.error, null);
  assert.equal(connected.keyFileUnsaved, false);
  assert.equal(await readFile(paths.stored(id), 'utf8'), secret);
  assert.equal(output.join('\n').includes(secret), false);
});

void test('connecting while the key file cannot be saved fails and keeps the notice; connecting after the save works clears it', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Unsaved key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  const blocked = await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI, id);
  assert.equal(blocked.error, USDC_AGENT_ERRORS.KEY_FILE);
  assert.equal(blocked.setup, undefined);
  assert.equal(blocked.keyFileUnsaved, true);
  await rm(paths.directory);
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.PI,
    id,
  );
  assert.equal(connected.error, null);
  assert.ok(connected.setup);
  assert.equal(connected.keyFileUnsaved, false);
  await f.run(USDC_API_ACTION.COPY_KEY, undefined, id);
  assert.equal(await readFile(paths.stored(id), 'utf8'), f.copied.at(-1));
});

void test('a key revoked after its file could not be saved is never written later', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Revoked key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  await rm(paths.directory);
  const revoked = await f.run(USDC_API_ACTION.REVOKE, undefined, id);
  assert.equal(revoked.error, null);
  await assert.rejects(stat(paths.stored(id)));
  const polled = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(polled.error, null);
  await assert.rejects(stat(paths.stored(id)));
});

void test('a key created in the app connects after a restart from its own key file, and a key whose file is gone is refused', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const secret = await secretOf(f);
  const other = await createKey(f, 'Saved key');
  const restarted = f.restart();
  t.after(() => restarted.close());
  const again = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CODEX,
    f.id,
    restarted,
  );
  assert.equal(again.error, null);
  assert.equal(await readFile(again.setup!.keyFile, 'utf8'), secret);
  await rm(desktopAgentPaths(f.files.profile).stored(other));
  const refused = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.OPENCODE,
    other,
    restarted,
  );
  assert.equal(refused.error, USDC_AGENT_ERRORS.KEY_MISSING);
  assert.equal(refused.setup, undefined);
  await assert.rejects(
    stat(desktopAgentPaths(f.files.profile).key(AGENT_TOOLS.OPENCODE, other)),
  );
});

void test('revoking a key keeps removing its other key files when one cannot be removed', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const [blocked] = (await readdir(paths.directory)).sort();
  assert.ok(blocked);
  await rm(join(paths.directory, blocked));
  await mkdir(join(paths.directory, blocked));
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  assert.deepEqual(await readdir(paths.directory), [blocked]);
});

void test("connecting reads a key from its tool file when the key's own file cannot be read", async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const secret = await secretOf(f);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const restarted = f.restart();
  t.after(() => restarted.close());
  await rm(paths.stored(f.id));
  await mkdir(paths.stored(f.id));
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CODEX,
    f.id,
    restarted,
  );
  assert.equal(connected.error, null);
  assert.equal(await readFile(connected.setup!.keyFile, 'utf8'), secret);
});

void test('a revoke that cannot remove a key file reports one remove record', async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await desktopAgentFixture({
    sink: (record) => records.push(record),
  });
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  const [blocked] = (await readdir(paths.directory)).sort();
  assert.ok(blocked);
  await rm(join(paths.directory, blocked));
  await mkdir(join(paths.directory, blocked));
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.ok(record);
  assert.equal(record.component, USDC_API_DIAGNOSTICS.component);
  assert.equal(record.operation, USDC_API_DIAGNOSTICS.operation);
  assert.equal(record.phase, USDC_API_DIAGNOSTIC_PHASES.REMOVE);
  assert.equal(record.code, USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED);
  assert.equal(
    record.level,
    USDC_API_DIAGNOSTIC_CODE_LEVELS[
      USDC_API_DIAGNOSTIC_CODES.KEY_FILE_REMOVE_FAILED
    ],
  );
});

void test('connecting a key whose file cannot be saved reports one more store record', async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await desktopAgentFixture({
    sink: (record) => records.push(record),
  });
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Unsaved key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  assert.equal(records.length, 1);
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.PI,
    id,
  );
  assert.equal(connected.error, USDC_AGENT_ERRORS.KEY_FILE);
  assert.equal(records.length, 2);
  const record = records.at(-1);
  assert.ok(record);
  assert.equal(record.phase, USDC_API_DIAGNOSTIC_PHASES.STORE);
  assert.equal(record.code, USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED);
  assert.equal(
    record.level,
    USDC_API_DIAGNOSTIC_CODE_LEVELS[
      USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED
    ],
  );
});

void test('a key file that cannot be saved reports one content-free record for the failed save', async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await desktopAgentFixture({
    sink: (record) => records.push(record),
  });
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Unsaved key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  await f.run(USDC_API_ACTION.COPY_KEY, undefined, id);
  const secret = f.copied.at(-1) ?? '';
  assert.match(secret, /^gyb_[A-Za-z0-9_-]{43}$/);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.ok(record);
  assert.equal(record.component, USDC_API_DIAGNOSTICS.component);
  assert.equal(record.operation, USDC_API_DIAGNOSTICS.operation);
  assert.equal(record.phase, USDC_API_DIAGNOSTIC_PHASES.STORE);
  assert.equal(record.code, USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED);
  const text = JSON.stringify(records);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(f.home), false);
});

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
