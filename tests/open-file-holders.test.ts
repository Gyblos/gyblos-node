import assert from 'node:assert/strict';
import { lstat, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  openOnlyHere,
  type HolderTools,
} from '@gyblos/runtime/open-file-holders';
import { WINDOWS } from '@gyblos/runtime/private-mode';

async function withFile(run: (path: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-holders-'));
  try {
    const path = join(root, 'left.lock');
    await writeFile(path, '');
    await run(path);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const answering = (
  platform: NodeJS.Platform,
  answer: () => string,
): HolderTools => ({ platform, run: async () => answer() });
const failing = () => {
  throw new Error('synthetic tool failure');
};

void test('a file nobody has open is proven unused on this computer', () =>
  withFile(async (path) =>
    assert.equal(await openOnlyHere(path, await lstat(path)), true),
  ));

void test('on macOS only an answer that lists this process alone is a proof', () =>
  withFile(async (path) => {
    const info = await lstat(path);
    const own = `p${process.pid}\nf20\n`;
    for (const [answer, expected] of [
      [() => own, true],
      [() => `p${process.ppid}\nf3\n${own}`, false],
      [() => '', false],
      [() => 'unexpected', false],
      [failing, false],
    ] as const)
      assert.equal(
        await openOnlyHere(path, info, answering('darwin', answer)),
        expected,
      );
  }));

void test('on Windows only a completed exclusive open is a proof', () =>
  withFile(async (path) => {
    const info = await lstat(path);
    for (const [answer, expected] of [
      [() => 'unused\r\n', true],
      [() => '', false],
      [failing, false],
    ] as const)
      assert.equal(
        await openOnlyHere(path, info, answering('win32', answer)),
        expected,
      );
  }));

void test(
  'on a Windows host a file that is open is never proven unused',
  { skip: !WINDOWS },
  () =>
    withFile(async (path) => {
      const file = await open(path, 'r+');
      try {
        assert.equal(await openOnlyHere(path, await lstat(path)), false);
      } finally {
        await file.close();
      }
    }),
);
