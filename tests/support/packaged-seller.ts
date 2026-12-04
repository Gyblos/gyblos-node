import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { promisify } from 'node:util';

import {
  archiveName,
  buildNative,
  lockedPackage,
  NATIVE,
  type NativeBuild,
} from '../../tooling/native-build';
import { REPOSITORY_ROOT } from './node-config-fixtures';

export const PACKAGED_VERSION = '0.0.0-test.1';

const run = promisify(execFile);
const UID = process.platform === 'win32' ? 'win32' : String(process.getuid?.());
const CACHE = join(tmpdir(), `gyblos-built-seller-${UID}`);
const RUN = join(CACHE, String(process.ppid));
const WAIT_STEPS = 600;
const LOCK_STALE_MS = 30_000;
const PRUNE_AFTER_MS = 60 * 60 * 1000;
const MAX_UNTRACKED_BYTES = 16 * 1024 * 1024;
const GIT_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
);

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function git(args: readonly string[]) {
  return run('git', ['--no-optional-locks', ...args], {
    cwd: REPOSITORY_ROOT,
    env: GIT_ENV,
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function fingerprint() {
  const [head, status, diff] = await Promise.all([
    git(['rev-parse', 'HEAD']),
    git(['status', '--porcelain', '-z', '-uall']),
    git(['diff', 'HEAD', '--binary']),
  ]);
  const hash = createHash('sha256')
    .update(head.stdout)
    .update(status.stdout)
    .update(diff.stdout);
  let budget = MAX_UNTRACKED_BYTES;
  for (const entry of status.stdout.split('\0')) {
    if (!entry.startsWith('?? ')) continue;
    hash.update(entry);
    const path = join(REPOSITORY_ROOT, entry.slice(3));
    const info = await lstat(path).catch(() => undefined);
    if (!info?.isFile() || info.size > budget) continue;
    budget -= info.size;
    hash.update(await readFile(path));
  }
  return hash.digest('hex');
}

async function digest(path: string) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}

async function binding(options: NativeBuild) {
  const require = createRequire(
    join(REPOSITORY_ROOT, 'packages/transport-iroh/package.json'),
  );
  const loader = createRequire(
    require.resolve(`${NATIVE.irohPackage}/package.json`),
  );
  const locked = await lockedPackage(NATIVE.targets[options.target].iroh);
  const [manifest, platform] = await Promise.all([
    readFile(loader.resolve(`${NATIVE.irohPackage}/package.json`), 'utf8'),
    readFile(
      loader.resolve(
        `@number0/${NATIVE.targets[options.target].iroh}/package.json`,
      ),
      'utf8',
    ),
  ]);
  return createHash('sha256')
    .update(manifest)
    .update(platform)
    .update(locked.version)
    .update(locked.sha512)
    .digest('hex');
}

async function cacheKey(options: NativeBuild) {
  const node = await stat(options.node ?? process.execPath);
  return createHash('sha256')
    .update(await fingerprint())
    .update(process.version)
    .update(`${node.size}:${node.mtimeMs}`)
    .update(await binding(options))
    .update(options.version)
    .update(options.target)
    .digest('hex')
    .slice(0, 24);
}

async function ownedDirectory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error(`${path} must be a real directory`);
  if (process.platform !== 'win32') {
    if (info.uid !== process.getuid?.())
      throw new Error(`${path} must belong to this user`);
    if ((info.mode & 0o077) !== 0)
      throw new Error(`${path} must not be group or world accessible`);
  }
}

async function inside(path: string, root: string) {
  return (await realpath(path)).startsWith((await realpath(root)) + sep);
}

async function place(cached: string, out: string, sha256: string) {
  await mkdir(out, { recursive: true });
  const archive = join(out, basename(cached));
  await copyFile(cached, archive);
  await copyFile(`${cached}.sha256`, `${archive}.sha256`);
  return { archive, sha256 };
}

async function prune() {
  const entries = await readdir(CACHE).catch(() => []);
  for (const entry of entries) {
    const path = join(CACHE, entry);
    if (path === RUN) continue;
    const info = await stat(path).catch(() => undefined);
    if (info && Date.now() - info.mtimeMs < PRUNE_AFTER_MS) continue;
    await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

async function ready(dir: string, name: string) {
  const archive = join(dir, name);
  const sidecar = `${archive}.sha256`;
  if (!existsSync(archive) || !existsSync(sidecar)) return null;
  const sha256 = await digest(archive);
  const [recorded = '', file = ''] = (await readFile(sidecar, 'utf8'))
    .trim()
    .split(/\s+/);
  if (recorded !== sha256 || file !== name) {
    await rm(dir, { recursive: true, force: true });
    return null;
  }
  return { archive, sha256 };
}

export async function sharedNativeBuild(options: NativeBuild) {
  await mkdir(CACHE, { recursive: true, mode: 0o700 });
  await ownedDirectory(CACHE);
  try {
    await mkdir(RUN, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await ownedDirectory(RUN);
  if (!(await inside(RUN, CACHE)))
    throw new Error(`${RUN} must be inside ${CACHE}`);
  await prune();
  const key = await cacheKey(options);
  const name = archiveName(options.version, options.target);
  const dir = join(RUN, key);
  const lock = `${dir}.lock`;
  for (let step = 0; step < WAIT_STEPS; step++) {
    const found = await ready(dir, name);
    if (found) return place(found.archive, options.out, found.sha256);
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    await ownedDirectory(dir);
    if (!(await inside(dir, RUN)))
      throw new Error(`${dir} must be inside ${RUN}`);
    let owner = false;
    try {
      await mkdir(lock);
      owner = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (owner)
      try {
        const built = await buildNative({ ...options, out: dir });
        if ((await digest(built.archive)) !== built.sha256)
          throw new Error('the packaged seller digest changed while building');
        return place(built.archive, options.out, built.sha256);
      } finally {
        await rm(lock, { recursive: true, force: true });
      }
    const held = await stat(lock).catch(() => undefined);
    if (held && Date.now() - held.mtimeMs > LOCK_STALE_MS)
      await rm(lock, { recursive: true, force: true });
    await delay(100);
  }
  throw new Error('the shared packaged seller did not finish');
}
