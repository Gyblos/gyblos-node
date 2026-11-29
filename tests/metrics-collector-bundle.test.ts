import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const WORKER = fileURLToPath(
  new URL('../apps/metrics-collector/src/worker.ts', import.meta.url),
);

void test('the metrics collector Worker bundles without the Solana SDK', async () => {
  const result = await build({
    entryPoints: [WORKER],
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    platform: 'neutral',
    conditions: ['workerd', 'worker', 'browser'],
    mainFields: ['browser', 'module', 'main'],
    external: [
      'cloudflare:*',
      ...builtinModules,
      ...builtinModules.map((name) => `node:${name}`),
    ],
    logLevel: 'silent',
  });
  const solana = Object.keys(result.metafile.inputs).filter((path) =>
    /[/\\]@solana(-program)?[/+\\]/.test(path),
  );
  assert.deepEqual(solana, []);
});
