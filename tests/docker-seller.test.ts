// The Docker seller files: Ollama on loopback with no published port, the seller in its namespace with init,
// SIGINT and grace to withdraw, the memory its headroom check needs, and an allowlisted build context.
// Offline text checks of the files; building the image is a manual step.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DIAGNOSTICS } from '@gyblos/config';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const read = (path: string) =>
  readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

void test('compose keeps Ollama on loopback, unpublished, and shares its namespace with the seller', () => {
  const compose = read('compose.yaml');
  assert.match(compose, /OLLAMA_HOST: 127\.0\.0\.1:11434/);
  assert.doesNotMatch(compose, /^\s*ports:/m);
  assert.doesNotMatch(compose, /0\.0\.0\.0/);
  assert.match(compose, /network_mode: service:ollama/);
  assert.match(compose, /restart: true/);
  assert.match(compose, /create_host_path: false/);
  assert.match(compose, /env_file:\s*\n\s*- \.\/seller\.env/);
  assert.match(
    read('examples/seller-docker.toml'),
    /url = "http:\/\/127\.0\.0\.1:11434\/"/,
  );
});

void test('the Ollama engine is pinned by digest beside its version, in compose.yaml and the installer', () => {
  const pinned = /image: (ollama\/ollama:0\.40\.0@sha256:[0-9a-f]{64})/;
  const compose = pinned.exec(read('compose.yaml'))?.[1];
  assert.ok(compose, 'compose.yaml pins the engine image');
  assert.ok(read('install.sh').includes(compose));
  assert.match(
    read('apps/docs/content/docs/sellers/manual-install.mdx'),
    pinned,
  );
});

void test('the seller stops with SIGINT, waits for withdrawal and has its memory headroom', () => {
  const compose = read('compose.yaml');
  assert.match(read('Dockerfile'), /^STOPSIGNAL SIGINT$/m);
  assert.match(compose, /stop_grace_period: 120s/);
  assert.match(compose, /^\s*init: true$/m);
  const limit = /mem_limit: (\d+)g/.exec(compose);
  assert.ok(limit, 'mem_limit');
  assert.ok(
    Number(limit[1]) * 1024 ** 3 > DIAGNOSTICS.minimumCgroupHeadroomBytes,
  );
});

void test('the image runs as the unprivileged node user with data in a private volume', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /^USER node$/m);
  assert.match(dockerfile, /install -d -o node -g node -m 0700 \/data/);
  assert.match(
    dockerfile,
    /ENV GYBLOS_HOME=\/data GYBLOS_CONFIG=\/config\/config\.toml/,
  );
  assert.equal(
    statSync(join(REPOSITORY_ROOT, 'docker/entrypoint.sh')).mode & 0o111,
    0o111,
  );
});

void test('the build context is an allowlist that never admits local state or secrets', () => {
  const ignored = read('.dockerignore').split(/\r?\n/);
  assert.equal(
    ignored.find((line) => line && !line.startsWith('#')),
    '*',
  );
  for (const entry of [
    '**/node_modules',
    '**/.local',
    '**/.env',
    '**/.env.*',
    '**/*.key',
    '**/AGENTS.local.md',
    '**/evidence',
  ])
    assert.ok(ignored.includes(entry), entry);
  // Nothing at the root is admitted that could hold local state or configuration.
  for (const entry of ['!.local', '!config.toml', '!seller.env', '!.git'])
    assert.equal(ignored.includes(entry), false, entry);
  assert.ok(read('.gitignore').split(/\r?\n/).includes('/seller.env'));
});

void test(
  'the image starts the seller with seller start and refuses a second daemon',
  { skip: process.platform === 'win32' },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyblos-entrypoint-'));
    try {
      const script = join(root, 'entrypoint.sh');
      await writeFile(
        script,
        read('docker/entrypoint.sh').replace('cd /app', 'cd "$APP_ROOT"'),
      );
      const node = join(root, 'node');
      await writeFile(node, '#!/bin/sh\necho "$@"\n');
      await chmod(node, 0o755);
      const run = (...args: string[]) =>
        spawnSync('sh', [script, ...args], {
          encoding: 'utf8',
          env: { PATH: `${root}:/usr/bin:/bin`, APP_ROOT: root },
        });
      const daemon = '--import tsx apps/node/src/bin.ts seller start\n';
      assert.equal(run().stdout, daemon);
      assert.equal(run('start').stdout, daemon);
      const second = run('gyblos', 'seller', 'start');
      assert.equal(second.status, 64);
      assert.equal(second.stdout, '');
      assert.match(second.stderr, /already runs in this container/);
      assert.equal(
        run('gyblos', 'seller', 'status').stdout,
        '--import tsx apps/node/src/bin.ts seller status\n',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
