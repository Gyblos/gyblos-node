import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function assertNativeUnavailable(entry: string) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      new URL('./missing-iroh.ts', import.meta.url).href,
      fileURLToPath(entry),
    ],
    {
      encoding: 'utf8',
      timeout: 60_000,
      maxBuffer: 65_536,
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1, `signal ${String(result.signal)}`);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: false,
    code: 'ACCEPTANCE_NATIVE_UNAVAILABLE',
  });
}
