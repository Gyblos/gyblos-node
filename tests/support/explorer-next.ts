import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  cp,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const APP = new URL('../../apps/explorer/', import.meta.url);
const next = createRequire(new URL('package.json', APP)).resolve(
  'next/dist/bin/next',
);
const COPIED = [
  'app',
  'boardui',
  'components',
  'lib',
  'package.json',
  'tsconfig.json',
  'next.config.ts',
  'postcss.config.json',
];

async function readSourcesEveryRender(dir: string) {
  const constants = join(dir, 'lib/constants.ts');
  const source = await readFile(constants, 'utf8');
  assert.match(source, /reuseMs: 30 \* 1000,/);
  await writeFile(
    constants,
    source.replace('reuseMs: 30 * 1000,', 'reuseMs: 0,'),
  );
}

export async function copyExplorer() {
  const dir = await mkdtemp(join(tmpdir(), 'gyblos-explorer-'));
  for (const name of COPIED)
    await cp(new URL(name, APP), join(dir, name), { recursive: true });
  await symlink(
    fileURLToPath(new URL('node_modules', APP)),
    join(dir, 'node_modules'),
    'junction',
  );
  await writeFile(
    join(dir, 'fonts.cjs'),
    "module.exports = new Proxy({}, { get: () => '@font-face { font-family: Fixture; src: local(Arial); }' });",
  );
  await readSourcesEveryRender(dir);
  return dir;
}

export const removeExplorer = (dir: string | undefined) =>
  dir ? rm(dir, { recursive: true, force: true }) : Promise.resolve();

export type Answer = (url: URL) => unknown;

function sources(current: () => Answer | null) {
  return createServer((request, response) => {
    const answer = current();
    if (!answer) {
      response.writeHead(503).end();
      return;
    }
    const payload = answer(new URL(request.url ?? '/', 'http://' + HOST));
    if (payload === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
}

async function started(app: ReturnType<typeof spawn>, log: { text: string }) {
  return new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error(log.text || 'Explorer did not start')),
      30_000,
    );
    app.once('close', () => {
      clearTimeout(timeout);
      reject(new Error(log.text || 'Explorer stopped'));
    });
    app.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    app.stdout?.on('data', (chunk: Buffer) => {
      log.text += chunk.toString();
      const local = /Local:\s+(http:\/\/127\.0\.0\.1:\d+)/.exec(log.text)?.[1];
      if (local && log.text.includes('Ready')) {
        clearTimeout(timeout);
        resolve(local);
      }
    });
    app.stderr?.on('data', (chunk: Buffer) => {
      log.text += chunk.toString();
    });
  });
}

export interface Explorer {
  render(
    answer: Answer | null,
    paths: readonly string[],
  ): Promise<{ pages: string[]; css: string }>;
  settled(): Promise<void>;
  close(): Promise<void>;
}

export async function startExplorer(): Promise<Explorer> {
  const dir = await copyExplorer();
  let answer: Answer | null = null;
  let idle = 0;
  let active = false;
  const fixture = sources(() => {
    if (!active) idle++;
    return answer;
  }).listen(0, HOST);
  await once(fixture, 'listening');
  const address = fixture.address();
  assert.ok(address && typeof address !== 'string');
  const source = 'http://' + HOST + ':' + address.port;
  const app = spawn(
    process.execPath,
    [next, 'dev', '--webpack', '--hostname', HOST, '--port', '0'],
    {
      cwd: dir,
      env: {
        ...process.env,
        GYBLOS_DISCOVERY_URL: source,
        GYBLOS_COLLECTOR_URL: source,
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_FONT_GOOGLE_MOCKED_RESPONSES: join(dir, 'fonts.cjs'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const closed = new Promise<void>((resolve) => {
    app.once('close', () => resolve());
  });
  const log = { text: '' };
  const close = async () => {
    app.kill();
    try {
      await closed;
    } finally {
      await new Promise<void>((resolve) => {
        fixture.close(() => resolve());
      });
      await removeExplorer(dir);
    }
  };
  try {
    const url = await started(app, log);
    return {
      async render(nextAnswer, paths) {
        assert.equal(active, false, 'renders run one at a time');
        assert.equal(idle, 0, `${idle} requests arrived between cases`);
        active = true;
        answer = nextAnswer;
        try {
          const pages: string[] = [];
          const stylesheets = new Set<string>();
          for (const path of paths) {
            const response = await fetch(url + path, {
              signal: AbortSignal.timeout(120_000),
            });
            assert.equal(response.status, 200, log.text);
            const page = await response.text();
            pages.push(page);
            for (const [, href] of page.matchAll(
              /<link\b[^>]*href="([^"]+\.css[^"]*)"/g,
            ))
              if (href) stylesheets.add(href);
          }
          let css = '';
          for (const href of stylesheets) {
            const response = await fetch(url + href, {
              signal: AbortSignal.timeout(60_000),
            });
            assert.equal(response.status, 200);
            css += await response.text();
          }
          return { pages, css };
        } finally {
          answer = null;
          active = false;
        }
      },
      async settled() {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 50);
        });
        assert.equal(idle, 0, `${idle} requests arrived between cases`);
        idle = 0;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
