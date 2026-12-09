import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DESKTOP_UPDATE } from '@gyblos/desktop/constants';
import {
  applyDesktopUpdate,
  extractDesktopUpdate,
  verifyDesktopBundle,
} from '@gyblos/desktop/update-bundle';
import { DesktopUpdateError } from '@gyblos/desktop/update-check';

import { DESKTOP_PACKAGE } from '../apps/desktop/scripts/constants';

const tag = '0.1.0-beta.18';
const requirement =
  'anchor apple generic and identifier "com.gyblos.desktop" and certificate leaf[subject.OU] = "4C8PN44PYA"';
const archiveBytes = Buffer.from('synthetic archive bytes');

async function scratch() {
  return mkdtemp(join(tmpdir(), 'gyblos-update-test-'));
}

void test('desktop update verifies the bundle identifier, version, code requirement and Gatekeeper before staging', async () => {
  const calls: { file: string; args: readonly string[] }[] = [];
  const run = async (file: string, args: readonly string[]) => {
    calls.push({ file, args });
    if (args.includes('CFBundleIdentifier')) return 'com.gyblos.desktop\n';
    if (args.includes('CFBundleShortVersionString')) return tag + '\n';
    return '';
  };
  assert.equal(DESKTOP_UPDATE.REQUIREMENT, requirement);
  await verifyDesktopBundle('/stage/Gyblos.app', tag, run);
  assert.ok(
    calls.some(
      ({ file, args }) =>
        file.endsWith('codesign') &&
        args.includes('--verify') &&
        args.includes('--deep') &&
        args.includes('-R=' + requirement) &&
        args.includes('/stage/Gyblos.app'),
    ),
  );
  assert.ok(
    calls.some(
      ({ file, args }) =>
        file.endsWith('spctl') &&
        args.includes('--assess') &&
        args.includes('/stage/Gyblos.app'),
    ),
  );

  const failing =
    (fail: string) => async (file: string, args: readonly string[]) => {
      if (file.endsWith(fail)) throw new Error('exit 1');
      if (args.includes('CFBundleIdentifier')) return 'com.gyblos.desktop\n';
      if (args.includes('CFBundleShortVersionString')) return tag + '\n';
      return '';
    };
  for (const tool of ['codesign', 'spctl']) {
    await assert.rejects(
      verifyDesktopBundle('/stage/Gyblos.app', tag, failing(tool)),
      (error: unknown) =>
        error instanceof DesktopUpdateError &&
        error.reason === DESKTOP_UPDATE.FAILURE.VERIFY,
    );
  }
  await assert.rejects(
    verifyDesktopBundle('/stage/Gyblos.app', '0.1.0-beta.99', run),
    (error: unknown) =>
      error instanceof DesktopUpdateError &&
      error.reason === DESKTOP_UPDATE.FAILURE.VERIFY,
  );
});

void test('desktop update extracts the archive with ditto and removes the archive it extracted', async () => {
  const dir = await scratch();
  try {
    const zip = join(dir, 'archive.zip');
    await writeFile(zip, archiveBytes);
    const stage = join(dir, 'stage');
    await mkdir(stage);
    const calls: { file: string; args: readonly string[] }[] = [];
    const bundle = await extractDesktopUpdate(
      zip,
      stage,
      async (file, args) => {
        calls.push({ file, args });
        await mkdir(join(stage, 'Gyblos.app'));
        return '';
      },
    );
    assert.equal(bundle, join(stage, 'Gyblos.app'));
    assert.ok(
      calls.some(
        ({ file, args }) =>
          file.endsWith('ditto') && args.includes('-x') && args.includes(stage),
      ),
    );
    await assert.rejects(readFile(zip));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('desktop update finds the app inside the folder the release archive packages', async () => {
  const dir = await scratch();
  try {
    const zip = join(dir, 'archive.zip');
    await writeFile(zip, archiveBytes);
    const stage = join(dir, 'stage');
    await mkdir(stage);
    const bundle = await extractDesktopUpdate(zip, stage, async () => {
      await mkdir(join(stage, 'Gyblos-darwin-arm64', 'Gyblos.app'), {
        recursive: true,
      });
      return '';
    });
    assert.equal(bundle, join(stage, 'Gyblos-darwin-arm64', 'Gyblos.app'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('desktop update extraction fails when the archive holds no single Gyblos app', async () => {
  for (const folders of [[], ['one', 'two']]) {
    const dir = await scratch();
    try {
      const zip = join(dir, 'archive.zip');
      await writeFile(zip, archiveBytes);
      const stage = join(dir, 'stage');
      await mkdir(stage);
      await assert.rejects(
        extractDesktopUpdate(zip, stage, async () => {
          for (const folder of folders)
            await mkdir(join(stage, folder, 'Gyblos.app'), { recursive: true });
          return '';
        }),
        (error: unknown) =>
          error instanceof DesktopUpdateError &&
          error.reason === DESKTOP_UPDATE.FAILURE.VERIFY,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

async function helperCase(
  name: string,
  codesignExit: number,
  prepare: (stage: string, target: string) => Promise<void>,
  check: (state: {
    target: string;
    stage: string;
    log: string;
    exists: (path: string) => Promise<boolean>;
  }) => Promise<void>,
) {
  const dir = await scratch();
  try {
    const target = join(dir, 'Applications', 'Gyblos.app');
    const stage = join(dir, 'Applications', '.Gyblos-update-' + name);
    const bin = join(dir, 'bin');
    await mkdir(target, { recursive: true });
    await mkdir(bin);
    await mkdir(join(stage, 'Gyblos.app'), { recursive: true });
    await writeFile(join(target, 'marker'), 'old');
    await writeFile(join(stage, 'Gyblos.app', 'marker'), 'new');
    const log = join(bin, 'log');
    await writeFile(
      join(bin, 'codesign'),
      '#!/bin/sh\necho codesign "$@" >> ' +
        log +
        '\nexit ' +
        codesignExit +
        '\n',
      { mode: 0o755 },
    );
    await writeFile(
      join(bin, 'open'),
      '#!/bin/sh\necho open "$@" >> ' + log + '\nexit 0\n',
      { mode: 0o755 },
    );
    await prepare(stage, target);
    const exited = spawnSync('/bin/sh', ['-c', 'exit 0']);
    const child = applyDesktopUpdate({
      pid: exited.pid ?? 0,
      bundle: join(stage, 'Gyblos.app'),
      target,
      stage,
      path: bin + ':/usr/bin:/bin',
    });
    await once(child, 'exit');
    await check({
      target,
      stage,
      log: await readFile(log, 'utf8').catch(() => ''),
      exists: (path) =>
        readFile(path).then(
          () => true,
          () => false,
        ),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

void test('desktop update swaps the verified bundle into place, removes the staging folder and reopens Gyblos', async () => {
  await helperCase(
    'ok',
    0,
    async () => {},
    async ({ target, stage, log, exists }) => {
      assert.equal(await readFile(join(target, 'marker'), 'utf8'), 'new');
      assert.equal(await exists(stage), false);
      assert.ok(
        log.includes('--verify --deep --strict') &&
          log.includes('-R=' + requirement),
      );
      assert.ok(log.includes('open ' + target));
    },
  );
});

void test('desktop update keeps the installed bundle when the staged bundle fails its requirement check', async () => {
  await helperCase(
    'bad',
    1,
    async () => {},
    async ({ target, stage, log, exists }) => {
      assert.equal(await readFile(join(target, 'marker'), 'utf8'), 'old');
      assert.equal(await exists(stage), false);
      assert.ok(log.includes('open ' + target));
    },
  );
});

void test('desktop update restores the installed bundle when the swap cannot finish', async () => {
  await helperCase(
    'swap',
    0,
    async (stage) => {
      await rm(join(stage, 'Gyblos.app'), { recursive: true });
    },
    async ({ target, stage, log, exists }) => {
      assert.equal(await readFile(join(target, 'marker'), 'utf8'), 'old');
      assert.equal(await exists(stage), false);
      assert.ok(log.includes('codesign'));
      assert.ok(log.includes('open ' + target));
    },
  );
});

void test('desktop update targets the bundle identity that packaging produces', () => {
  assert.equal(DESKTOP_UPDATE.APP_NAME, DESKTOP_PACKAGE.name + '.app');
  assert.equal(DESKTOP_UPDATE.BUNDLE_ID, DESKTOP_PACKAGE.bundleId);
});
