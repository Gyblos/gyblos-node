import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  archiveName,
  buildNative,
  type NativeBuild,
} from '../../tooling/native-build';

export const PACKAGED_VERSION = '0.0.0-test.1';

const run = promisify(execFile);
const REPOSITORY = fileURLToPath(new URL('../../', import.meta.url));
const CACHE = join(tmpdir(), 'gyblos-built-seller');
const RUN = join(CACHE, String(process.ppid));
const WAIT_STEPS = 6000;
const PRUNE_AFTER_MS = 6 * 60 * 60 * 1000;

const delay = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

async function fingerprint() {
  const [head, status, diff] = await Promise.all([
    run('git', ['rev-parse', 'HEAD'], { cwd: REPOSITORY }),
    run('git', ['status', '--porcelain', '-z', '-uall'], { cwd: REPOSITORY }),
    run('git', ['diff', 'HEAD', '--binary'], {
      cwd: REPOSITORY,
      maxBuffer: 64 * 1024 * 1024,
    }),
  ]);
  const hash = createHash('sha256')
    .update(head.stdout)
    .update(status.stdout)
    .update(diff.stdout);
  for (const entry of status.stdout.split('\0')) {
    if (!entry.startsWith('?? ')) continue;
    const path = entry.slice(3);
    hash.update(path);
    const body = await readFile(join(REPOSITORY, path)).catch(() => undefined);
    if (body) hash.update(body);
  }
  return hash.digest('hex');
}

async function cacheKey(options: NativeBuild) {
  return createHash('sha256')
    .update(await fingerprint())
    .update(process.version)
    .update(options.node ?? '')
    .update(options.version)
    .update(options.target)
    .digest('hex')
    .slice(0, 24);
}

async function claim(lock: string) {
  try {
    await mkdir(lock);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return false;
  }
}

async function place(cached: string, out: string) {
  await mkdir(out, { recursive: true });
  const archive = join(out, basename(cached));
  const sidecar = `${archive}.sha256`;
  const pairs: readonly (readonly [string, string])[] = [
    [cached, archive],
    [`${cached}.sha256`, sidecar],
  ];
  for (const [source, target] of pairs)
    try {
      await link(source, target);
    } catch {
      await copyFile(source, target);
    }
  const [sha256 = ''] = (await readFile(sidecar, 'utf8')).split('  ');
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

export async function sharedNativeBuild(options: NativeBuild) {
  await mkdir(RUN, { recursive: true });
  await prune();
  const key = await cacheKey(options);
  const dir = join(RUN, key);
  const archive = join(dir, archiveName(options.version, options.target));
  const sidecar = `${archive}.sha256`;
  const lock = `${dir}.lock`;
  for (let step = 0; step < WAIT_STEPS; step++) {
    if (existsSync(archive) && existsSync(sidecar))
      return place(archive, options.out);
    if (await claim(lock)) {
      try {
        await mkdir(dir, { recursive: true });
        const built = await buildNative({ ...options, out: dir });
        return place(built.archive, options.out);
      } finally {
        await rm(lock, { recursive: true, force: true });
      }
    }
    await delay(100);
  }
  throw new Error('the shared packaged seller did not finish');
}
