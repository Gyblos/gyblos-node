import assert from 'node:assert/strict';
import test from 'node:test';

import { DESKTOP_UPDATE } from '@gyblos/desktop/constants';
import {
  type DesktopArchive,
  type DesktopUpdate,
} from '@gyblos/desktop/update-check';
import {
  createDesktopInstall,
  type DesktopInstallDeps,
} from '@gyblos/desktop/update-install';

const tag = '0.1.0-beta.18';
const base = 'gyblos-desktop-' + tag + '-darwin-arm64';
const archive: DesktopArchive = {
  name: base + '.zip',
  url:
    'https://github.com/Gyblos/gyblos-node/releases/download/v' +
    tag +
    '/' +
    base +
    '.zip',
  checksumUrl:
    'https://github.com/Gyblos/gyblos-node/releases/download/v' +
    tag +
    '/' +
    base +
    '.zip.sha256',
  size: 23,
};

function install(overrides: Partial<DesktopInstallDeps> = {}) {
  const calls: string[] = [];
  const deps: DesktopInstallDeps = {
    inApplications: () => true,
    writable: () => true,
    stage: async () => {
      calls.push('stage');
      return '/Applications/.Gyblos-update-test';
    },
    download: async (_archive, _version, progress) => {
      calls.push('download');
      progress(42);
      return '/tmp/archive.zip';
    },
    extract: async () => {
      calls.push('extract');
      return '/Applications/.Gyblos-update-test/Gyblos.app';
    },
    verify: async () => {
      calls.push('verify');
    },
    discard: async () => {
      calls.push('discard');
    },
    apply: () => {
      calls.push('apply');
    },
    ...overrides,
  };
  return { calls, machine: createDesktopInstall(deps) };
}

void test('desktop install shows download progress and becomes ready only after verification', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { machine, calls } = install({
    download: async (_archive, _version, progress) => {
      progress(42);
      await gate;
      return '/tmp/archive.zip';
    },
  });
  const pending = machine.start({ available: tag, archive });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(machine.view(), {
    phase: DESKTOP_UPDATE.PHASE.DOWNLOADING,
    percent: 42,
    failure: null,
  });
  release();
  await pending;
  assert.deepEqual(machine.view(), {
    phase: DESKTOP_UPDATE.PHASE.READY,
    percent: 100,
    failure: null,
  });
  assert.deepEqual(calls, ['stage', 'extract', 'verify']);
});

void test('desktop install starts one download at a time and restarts only a verified bundle', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const applied: string[][] = [];
  const { machine, calls } = install({
    download: async () => {
      calls.push('download');
      await gate;
      return '/tmp/archive.zip';
    },
    apply: (bundle, stage) => {
      applied.push([bundle, stage]);
    },
  });
  assert.throws(() => machine.restart(), /not ready/);
  const first = machine.start({ available: tag, archive });
  await machine.start({ available: tag, archive });
  release();
  await first;
  assert.equal(calls.filter((call) => call === 'download').length, 1);
  machine.restart();
  assert.deepEqual(applied, [
    [
      '/Applications/.Gyblos-update-test/Gyblos.app',
      '/Applications/.Gyblos-update-test',
    ],
  ]);
});

void test('desktop install reports a missing in-place copy without downloading anything', async () => {
  const { machine, calls } = install({ inApplications: () => false });
  await machine.start({ available: tag, archive });
  assert.deepEqual(machine.view(), {
    phase: DESKTOP_UPDATE.PHASE.FAILED,
    percent: 0,
    failure: DESKTOP_UPDATE.FAILURE.NOT_IN_APPLICATIONS,
  });
  assert.deepEqual(calls, []);
});

void test('desktop install reports a read-only Applications folder without downloading anything', async () => {
  const { machine, calls } = install({ writable: () => false });
  await machine.start({ available: tag, archive });
  assert.deepEqual(machine.view(), {
    phase: DESKTOP_UPDATE.PHASE.FAILED,
    percent: 0,
    failure: DESKTOP_UPDATE.FAILURE.NOT_WRITABLE,
  });
  assert.deepEqual(calls, []);
});

void test('desktop install names the failed step without exposing download or command text', async () => {
  const network = install({
    download: async () => {
      throw new Error('https://secret.example/token');
    },
  });
  await network.machine.start({ available: tag, archive });
  assert.equal(network.machine.view().failure, DESKTOP_UPDATE.FAILURE.DOWNLOAD);
  assert.ok(!JSON.stringify(network.machine.view()).includes('secret'));
  assert.ok(network.calls.includes('discard'));

  const verify = install({
    verify: async () => {
      throw new Error('bad signature');
    },
  });
  await verify.machine.start({ available: tag, archive });
  assert.equal(verify.machine.view().failure, DESKTOP_UPDATE.FAILURE.VERIFY);
  assert.ok(verify.calls.includes('discard'));
  assert.ok(!verify.calls.includes('apply'));
});

void test('desktop install reports full progress once the download finishes, before extraction', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { machine } = install({
    download: async (_archive, _version, progress) => {
      progress(42);
      return '/tmp/archive.zip';
    },
    extract: async () => {
      await gate;
      return '/Applications/.Gyblos-update-test/Gyblos.app';
    },
  });
  const pending = machine.start({ available: tag, archive });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(machine.view(), {
    phase: DESKTOP_UPDATE.PHASE.DOWNLOADING,
    percent: DESKTOP_UPDATE.PROGRESS.SCALE,
    failure: null,
  });
  release();
  await pending;
});

void test('desktop install reports a failure to create the staging folder as a read-only Applications folder', async () => {
  const { machine, calls } = install({
    stage: async () => {
      throw new Error('EACCES /Applications/.Gyblos-update-test');
    },
  });
  await machine.start({ available: tag, archive });
  assert.equal(machine.view().failure, DESKTOP_UPDATE.FAILURE.NOT_WRITABLE);
  assert.deepEqual(calls, []);
});

void test('desktop install keeps the version it is installing when a later release check cannot see it', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { machine } = install({
    download: async (_archive, _version, progress) => {
      progress(42);
      await gate;
      return '/tmp/archive.zip';
    },
  });
  const offline: DesktopUpdate = {
    current: '0.1.0-beta.17',
    available: null,
    installable: false,
    archive: null,
  };
  assert.equal(machine.status(offline).available, null);
  const pending = machine.start({ available: tag, archive });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(machine.status(offline), {
    current: '0.1.0-beta.17',
    available: tag,
    installable: true,
    phase: DESKTOP_UPDATE.PHASE.DOWNLOADING,
    percent: 42,
    failure: null,
  });
  release();
  await pending;
  assert.equal(machine.status(offline).phase, DESKTOP_UPDATE.PHASE.READY);
  assert.equal(machine.status(offline).available, tag);
  assert.equal(machine.status(offline).installable, true);
});

void test('desktop install starts the replacement helper once when Restart is pressed twice', async () => {
  const applied: string[] = [];
  const { machine } = install({
    apply: (bundle) => {
      applied.push(bundle);
    },
  });
  await machine.start({ available: tag, archive });
  machine.restart();
  machine.restart();
  assert.equal(applied.length, 1);
});
