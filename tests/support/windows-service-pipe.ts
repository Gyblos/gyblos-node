import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { HOME_FILES } from '@gyblos/config/home';
import { SERVICE } from '@gyblos/node-app/constants';
import { pipeName } from '@gyblos/node-app/service-windows';
import { STOP_MESSAGE } from '@gyblos/runtime';

export async function withRoot(run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-service-pipe-'));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await run(root);
  } finally {
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
  }
}

export async function fixture(root: string) {
  const home = join(root, 'home');
  await mkdir(home, { mode: 0o700 });
  await writeFile(join(home, 'seller.env'), '', { mode: 0o600 });
  const config = join(home, 'config.toml');
  await writeFile(config, '');
  const program = join(root, 'seller.mjs');
  const record = join(root, 'seller.txt');
  await writeFile(
    program,
    `import { appendFileSync } from 'node:fs';\nconst work = setInterval(() => {}, 1000);\nappendFileSync(${JSON.stringify(record)}, 'started\\n');\nprocess.on('message', (message) => {\n  if (message === ${JSON.stringify(STOP_MESSAGE)}) {\n    clearInterval(work);\n    process.exit(0);\n  }\n});\n`,
  );
  return {
    args: ['--home', home, '--config', config],
    home,
    program,
    record,
  };
}

export async function waitForStarts(path: string, count: number) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text.split('\n').filter(Boolean).length >= count) return text;
    await delay(25);
  }
  throw new Error(`${path} never recorded ${count} starts`);
}

export function listen(server: Server, path: string) {
  return new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => resolve());
  });
}

export function close(server: Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

export const pipeFile = (home: string) => join(home, HOME_FILES.servicePipe);
export const readPipeSecret = async (home: string) =>
  (await readFile(pipeFile(home), 'utf8')).trim();
export const writePipe = (home: string, secret: string) =>
  writeFile(pipeFile(home), `${secret}\n`, { mode: 0o600 });
export const newPipe = () =>
  pipeName(randomBytes(SERVICE.pipeSecretBytes).toString('hex'));
export const missing = (path: string) =>
  readFile(path, 'utf8').catch(() => undefined);
