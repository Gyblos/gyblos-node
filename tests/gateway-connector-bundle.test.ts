import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NATIVE_CAPABILITY } from './support/native-runtime';

void test(
  'the bundled buyer stays inert on import and runs its startup checks on direct launch',
  {
    skip: process.platform === 'win32' || NATIVE_CAPABILITY.bindingSkip,
  },
  (t) => {
    const cwd = mkdtempSync(join(tmpdir(), 'gyblos-gateway-connector-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const app = fileURLToPath(new URL('../apps/gateway/', import.meta.url));
    symlinkSync(join(app, 'src'), join(cwd, 'src'), 'junction');
    const run = (...args: string[]) =>
      spawnSync(process.execPath, args, {
        cwd,
        encoding: 'utf8',
        timeout: 60000,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          GYBLOS_HOME: join(cwd, 'home'),
          GYBLOS_LAB_HOME: join(cwd, 'lab'),
        },
      });
    const bundle = run(
      '--import',
      import.meta.resolve('tsx'),
      join(app, 'scripts/connector.ts'),
    );
    assert.equal(bundle.status, 0);
    const file = join(cwd, 'dist/connector/main.cjs');
    const imported = run('--require', file, '--eval', '');
    assert.equal(imported.status, 0);
    assert.doesNotMatch(imported.stderr, /GATEWAY_FAILURE/);
    const launched = run(file);
    assert.equal(launched.status, 1);
    assert.match(launched.stderr, /GATEWAY_FAILURE/);
    assert.equal(existsSync(join(cwd, 'home')), false);
  },
);
