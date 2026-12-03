// Verifies independent diagnostic controls and owned lifecycle using temporary product homes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { NODE_ENVIRONMENT, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { NODE_CONFIG_FILENAME } from '@gyblos/node/constants';
import {
  createLocalDiagnostics,
  loadLocalDiagnostics,
  openLocalDiagnostics,
} from '@gyblos/node/diagnostics-startup';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  readDiagnostics,
} from '@gyblos/runtime/diagnostics';

const BASE = 'version = 1\n[node]\nnetwork = "devnet"\n';
void test('diagnostic configuration is strict and independent of telemetry', () => {
  const result = parseNodeConfig(
    BASE +
      '\n[telemetry]\nfile = false\n[diagnostics]\nenabled = true\nlevel = "debug"\n',
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.config.telemetry?.file, false);
    assert.equal(result.config.diagnostics?.level, DIAGNOSTIC_LEVELS.DEBUG);
  }
  for (const text of [
    'level = "SECRET-CANARY"',
    'enabled = "true"',
    'upload = true',
  ]) {
    const invalid = parseNodeConfig(BASE + '\n[diagnostics]\n' + text);
    assert.equal(invalid.ok, false);
    assert.ok(!JSON.stringify(invalid).includes('SECRET-CANARY'));
  }
});
void test('local diagnostics default to warnings, carry release version and close their own storage', async () => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-diagnostics-startup-'),
  );
  const env = { GYBLOS_HOME: root, [NODE_ENVIRONMENT.version]: '0.1.0-beta.9' };
  const local = createLocalDiagnostics(env, 'buyer');
  const channel = createDiagnostics({
    component: 'synthetic',
    operation: 'request',
    phases: ['execute'],
    codes: ['FAILED'],
    level: DIAGNOSTIC_LEVELS.DEBUG,
    sink: local.write,
  });
  try {
    assert.deepEqual(await loadLocalDiagnostics(env, root), {});
    channel.start().report({
      phase: 'execute',
      code: 'FAILED',
      level: DIAGNOSTIC_LEVELS.DEBUG,
    });
    assert.deepEqual(await readdir(root), []);
    channel.start().report({ phase: 'execute', code: 'FAILED' });
    await local.close();
    const records = await readDiagnostics(
      rolePathIn(env, 'buyer', ROLE_FILES.diagnostics),
    );
    assert.equal(records.length, 1);
    assert.equal(records[0]?.version, env[NODE_ENVIRONMENT.version]);
    assert.equal(local.health().failed, false);
    assert.equal(local.health().closed, true);
  } finally {
    await local.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('local sink projects before touching hostile extra fields', async () => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-diagnostics-projection-'),
  );
  const local = createLocalDiagnostics({ GYBLOS_HOME: root }, 'buyer');
  let accessed = false;
  try {
    createDiagnostics({
      component: 'synthetic',
      operation: 'request',
      phases: ['execute'],
      codes: ['FAILED'],
      sink: (record) => {
        Object.defineProperty(record, 'extra', {
          enumerable: true,
          get() {
            accessed = true;
            throw new Error('SECRET-CANARY');
          },
        });
        local.write(record);
      },
    })
      .start()
      .report({ phase: 'execute', code: 'FAILED' });
    assert.equal(accessed, false);
  } finally {
    await local.close();
    await rm(root, { recursive: true, force: true });
  }
});

void test('opened local diagnostics follow the configured switch and level, and fall back to defaults on an unreadable config', async () => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-diagnostics-open-'),
  );
  const written = async (config: string | null) => {
    const home = await mkdtemp(join(root, 'home-'));
    if (config !== null)
      await writeFile(join(home, NODE_CONFIG_FILENAME), config, {
        mode: 0o600,
      });
    const env = { GYBLOS_HOME: home };
    const local = await openLocalDiagnostics(env, 'buyer', home);
    const channel = createDiagnostics({
      component: 'synthetic',
      operation: 'withdraw',
      phases: ['step'],
      codes: ['FAILED'],
      sink: local.write,
    });
    channel
      .start()
      .report({ phase: 'step', code: 'FAILED', level: DIAGNOSTIC_LEVELS.WARN });
    channel.start().report({
      phase: 'step',
      code: 'FAILED',
      level: DIAGNOSTIC_LEVELS.ERROR,
    });
    await local.close();
    return (
      await readDiagnostics(rolePathIn(env, 'buyer', ROLE_FILES.diagnostics))
    )
      .map((record) => record.level)
      .sort();
  };
  try {
    assert.deepEqual(
      await written(BASE + '\n[diagnostics]\nenabled = false\n'),
      [],
    );
    assert.deepEqual(
      await written(BASE + '\n[diagnostics]\nlevel = "error"\n'),
      [DIAGNOSTIC_LEVELS.ERROR],
    );
    assert.deepEqual(await written('not = [valid'), [
      DIAGNOSTIC_LEVELS.ERROR,
      DIAGNOSTIC_LEVELS.WARN,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test(
  'opening local diagnostics does not wait on a config path that is a pipe',
  { skip: process.platform === 'win32' },
  async () => {
    const home = await mkdtemp(
      join(await realpath(tmpdir()), 'gyb-diagnostics-pipe-'),
    );
    const path = join(home, NODE_CONFIG_FILENAME);
    execFileSync('mkfifo', [path]);
    let rescued = false;
    const rescue = setTimeout(() => {
      rescued = true;
      closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
    }, 1_000);
    try {
      const local = await openLocalDiagnostics(
        { GYBLOS_HOME: home },
        'buyer',
        home,
      );
      await local.close();
      assert.equal(rescued, false);
      assert.equal(local.health().enabled, true);
    } finally {
      clearTimeout(rescue);
      await rm(home, { recursive: true, force: true });
    }
  },
);
