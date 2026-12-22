import assert from 'node:assert/strict';
import {
  chmod,
  link,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import {
  PrivateFileError,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { replaceDuringReads } from './support/file-replacement';

const MAX = 1024;

const refused = (error: unknown) =>
  error instanceof PrivateFileError &&
  error.code === PRIVATE_FILE_CODES.UNAVAILABLE;

async function withRoot(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-private-'));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test(
  'a read that meets an atomic replacement returns the new file, and endless replacement is refused',
  { skip: process.platform === 'win32' },
  () =>
    withRoot(async (root) => {
      const file = join(root, 'state.json');
      await writePrivateFile(file, '{"v":1}', MAX);
      let restore = await replaceDuringReads(file, '{"v":2}', 1);
      try {
        assert.equal(await readPrivateFile(file, MAX), '{"v":2}');
      } finally {
        restore();
      }
      restore = await replaceDuringReads(file, '{"v":2}');
      try {
        await assert.rejects(readPrivateFile(file, MAX), refused);
      } finally {
        restore();
      }
    }),
);

void test(
  'a replacement met during a read passes the same checks as the first file',
  { skip: process.platform === 'win32' },
  () =>
    withRoot(async (root) => {
      const other = join(root, 'other.json');
      const spoils = [
        (next: string) => chmod(next, 0o644),
        (next: string) => link(next, other),
        (next: string) => writeFile(next, 'x'.repeat(MAX + 1)),
        async (next: string) => {
          await rename(next, other);
          await symlink(other, next);
        },
      ];
      for (const [index, spoil] of spoils.entries()) {
        const file = join(root, `state-${index}.json`);
        await writePrivateFile(file, '{"v":1}', MAX);
        const restore = await replaceDuringReads(file, '{"v":2}', 1, spoil);
        try {
          await assert.rejects(readPrivateFile(file, MAX), refused);
        } finally {
          restore();
        }
        await rm(other, { force: true });
      }
    }),
);
