// Private file primitives and the process lock: owner-only directories without symlinked
// components, bounded no-follow reads, atomic writes, and a lock only a dead owner can lose.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PRIVATE_FILE_CODES, PROCESS_LOCK } from '@gyblos/runtime/constants';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  PRIVATE_TEMPORARY_SUFFIX,
  PrivateFileError,
  privateTemporaryPath,
  processLockLiveOwner,
  readPrivateFile,
  tryAcquireProcessLock,
  writePrivateFile,
  writePrivateFileOnce,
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

void test('directories and files are created owner-only and written atomically', () =>
  withRoot(async (root) => {
    const directory = join(root, 'a', 'b');
    await ensurePrivateDirectory(directory);
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    const file = join(directory, 'state.json');
    assert.equal(await readPrivateFile(file, MAX), undefined);
    await writePrivateFile(file, '{"v":1}', MAX);
    await writePrivateFile(file, '{"v":2}', MAX);
    assert.equal(await readPrivateFile(file, MAX), '{"v":2}');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(await readdir(directory), ['state.json']);
    await assert.rejects(
      writePrivateFile(file, 'x'.repeat(MAX + 1), MAX),
      refused,
    );
  }));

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

void test('a private audit file is created once even with concurrent writers', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const file = join(root, 'audit.json');
    const results = await Promise.allSettled([
      writePrivateFileOnce(file, '{"decision":1}', MAX),
      writePrivateFileOnce(file, '{"decision":2}', MAX),
    ]);
    assert.equal(
      results.filter((result) => result.status === 'fulfilled').length,
      1,
    );
    assert.equal(
      results.filter((result) => result.status === 'rejected').length,
      1,
    );
    assert.ok(
      ['{"decision":1}', '{"decision":2}'].includes(
        (await readPrivateFile(file, MAX)) ?? '',
      ),
    );
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  }));

void test('symlinked components, wrong modes, oversized and special files are refused', () =>
  withRoot(async (root) => {
    const real = join(root, 'real');
    await mkdir(real, { mode: 0o700 });
    await symlink(real, join(root, 'link'));
    await assert.rejects(
      ensurePrivateDirectory(join(root, 'link', 'x')),
      refused,
    );
    const directory = join(root, 'private');
    await ensurePrivateDirectory(directory);
    const file = join(directory, 'state.json');
    await writeFile(file, 'x'.repeat(MAX + 1), { mode: 0o600 });
    await assert.rejects(readPrivateFile(file, MAX), refused);
    await writeFile(file, '{}', { mode: 0o644 });
    await chmod(file, 0o644);
    await assert.rejects(readPrivateFile(file, MAX), refused);
    await rm(file);
    await symlink(join(root, 'elsewhere'), file);
    await assert.rejects(readPrivateFile(file, MAX), refused);
    await rm(file);
    // A FIFO must be refused without blocking the reader.
    if (spawnSync('mkfifo', [file]).status === 0)
      await assert.rejects(readPrivateFile(file, MAX), refused);
  }));

void test('a held process lock refuses a second holder and is released only by its owner', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const lock = await acquireProcessLock(path);
    assert.equal(await tryAcquireProcessLock(path), undefined);
    await assert.rejects(acquireProcessLock(path), refused);
    await lock.verify();
    await lock.release();
    const again = await tryAcquireProcessLock(path);
    assert.ok(again);
    await again.release();
  }));

void test('a live process lock returns its owner tag', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const lock = await acquireProcessLock(path, { tag: 'current' });
    assert.deepEqual(await processLockLiveOwner(path), {
      pid: process.pid,
      host: hostname(),
      tag: 'current',
    });
    await lock.release();
    assert.equal(await processLockLiveOwner(path), undefined);
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, host: hostname(), tag: 1 }),
      { mode: 0o600 },
    );
    await assert.rejects(processLockLiveOwner(path), refused);
    await assert.rejects(tryAcquireProcessLock(path), refused);
    await writeFile(path, 'not a process lock', { mode: 0o600 });
    await assert.rejects(processLockLiveOwner(path), refused);
  }));

void test('a foreign-host lock is unjudgeable, not a live owner', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await writeFile(path, JSON.stringify({ pid: dead, host: 'another-host' }), {
      mode: 0o600,
    });
    await assert.rejects(tryAcquireProcessLock(path), refused);
  }));

void test('a lock owner outside the process-id range is malformed', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    for (const pid of [0, -1, PROCESS_LOCK.maxPid + 1]) {
      await writeFile(path, JSON.stringify({ pid, host: hostname() }), {
        mode: 0o600,
      });
      await assert.rejects(tryAcquireProcessLock(path), refused);
    }
  }));

void test('a no-takeover lock refuses even an apparently stale owner', () =>
  withRoot(async (root) => {
    const path = join(root, 'ledger.lock');
    const owner = JSON.stringify({ pid: process.pid, host: hostname() });
    await writeFile(path, owner, { mode: 0o600 });
    await assert.rejects(
      acquireProcessLock(path, { allowTakeover: false }),
      refused,
    );
    assert.equal(await readPrivateFile(path, MAX), owner);
  }));

void test('only a lock whose owner process is gone is taken over', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await writeFile(path, JSON.stringify({ pid: dead, host: hostname() }), {
      mode: 0o600,
    });
    const lock = await acquireProcessLock(path);
    await lock.verify();
    await lock.release();
    for (const owner of [
      { pid: process.ppid, host: hostname() },
      { pid: dead, host: 'another-host' },
    ]) {
      await writeFile(path, JSON.stringify(owner), { mode: 0o600 });
      await assert.rejects(acquireProcessLock(path), refused);
      await rm(path);
    }
  }));

void test('a lock replaced under its holder fails verification instead of being deleted', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const lock = await acquireProcessLock(path);
    await rm(path);
    await writeFile(path, 'someone else', { mode: 0o600 });
    await assert.rejects(lock.verify(), refused);
    await assert.rejects(lock.release(), refused);
    assert.equal((await stat(path)).isFile(), true);
  }));

void test('a lock moved aside and replaced fails verification', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const lock = await acquireProcessLock(path);
    // The held file still exists with one link, just under another name.
    await rename(path, join(root, 'moved.lock'));
    await writeFile(path, 'someone else', { mode: 0o600 });
    await assert.rejects(lock.verify(), refused);
  }));

void test('the own pid in a lock it does not hold is stale, as after a container restart', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    await writeFile(
      path,
      JSON.stringify({ pid: process.pid, host: hostname() }),
      { mode: 0o600 },
    );
    const lock = await acquireProcessLock(path);
    // Held now, so this process's second acquisition is refused.
    await assert.rejects(acquireProcessLock(path), refused);
    await lock.release();
  }));

void test('a lock abandoned and collected never makes a reused inode pass for this process’s own', () => {
  // Run apart, with the collector exposed, so freed inodes are reused within the run as on Linux CI.
  const result = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      '--import',
      'tsx',
      join(import.meta.dirname, 'support', 'lock-reuse.ts'),
    ],
    { encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(result.stdout.trim(), 'ok', result.stderr);
});

void test('a takeover guard left by a crash refuses takeover until removed', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await writeFile(path, JSON.stringify({ pid: dead, host: hostname() }), {
      mode: 0o600,
    });
    await writeFile(`${path}.takeover`, '', { mode: 0o600 });
    await assert.rejects(acquireProcessLock(path), refused);
    await rm(`${path}.takeover`);
    await (await acquireProcessLock(path)).release();
  }));

function contend(path: string, holdMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        join(import.meta.dirname, 'support', 'lock-contender.ts'),
        path,
        String(holdMs),
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', reject);
    child.on('close', () => resolve(output.trim()));
  });
}

void test('processes racing to take over a dead lock never hold it at the same time', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const dead = spawnSync(process.execPath, ['-e', '']).pid;
    await writeFile(path, JSON.stringify({ pid: dead, host: hostname() }), {
      mode: 0o600,
    });
    const outputs = await Promise.all(
      Array.from({ length: 6 }, () => contend(path, 300)),
    );
    const held = outputs
      .filter((line) => line.startsWith('held '))
      .map((line) => line.split(' ').slice(1).map(Number))
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
    assert.ok(held.length >= 1, outputs.join('\n'));
    for (let index = 1; index < held.length; index++)
      assert.ok((held[index]?.[0] ?? 0) >= (held[index - 1]?.[1] ?? 0));
    assert.ok(
      outputs.every((line) => line === 'refused' || line.startsWith('held ')),
    );
  }));

void test('one lock reached through another spelling of its path is still one lock', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(join(root, 'real'));
    await symlink(join(root, 'real'), join(root, 'alias'));
    const lock = await acquireProcessLock(join(root, 'real', 'ledger.lock'));
    await assert.rejects(
      acquireProcessLock(join(root, 'alias', 'ledger.lock')),
      refused,
    );
    const alternate = join(root, 'real', 'LEDGER.lock');
    const alternateInfo = await stat(alternate).catch((error: unknown) => {
      assert.ok(error instanceof Error && 'code' in error);
      assert.equal(error.code, 'ENOENT');
      return undefined;
    });
    if (alternateInfo) {
      // Case-insensitive volumes resolve both names to the held file.
      const originalInfo = await stat(join(root, 'real', 'ledger.lock'));
      assert.equal(alternateInfo.dev, originalInfo.dev);
      assert.equal(alternateInfo.ino, originalInfo.ino);
      await assert.rejects(acquireProcessLock(alternate), refused);
    } else {
      // On case-sensitive volumes the uppercase name is an independent file.
      const independent = await acquireProcessLock(alternate);
      await independent.verify();
      await independent.release();
    }
    await lock.verify();
    await lock.release();
  }));

void test('releasing a lock again never frees a newer holder', () =>
  withRoot(async (root) => {
    await ensurePrivateDirectory(root);
    const path = join(root, 'ledger.lock');
    const first = await acquireProcessLock(path);
    await first.release();
    const second = await acquireProcessLock(path);
    await first.release();
    await assert.rejects(acquireProcessLock(path), refused);
    await second.verify();
    await second.release();
  }));

void test('the temporary path of a private write matches the exported suffix and strips back to its file', () => {
  const path = join(tmpdir(), 'key.key');
  const temporary = privateTemporaryPath(path);
  assert.match(temporary, PRIVATE_TEMPORARY_SUFFIX);
  assert.equal(temporary.replace(PRIVATE_TEMPORARY_SUFFIX, ''), path);
});
