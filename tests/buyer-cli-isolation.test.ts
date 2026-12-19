import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buyer, configured } from './support/buyer-cli-json';

void test('buyer CLI fixtures ignore inherited agent directories in both output modes', async (t) => {
  const fixture = await configured(t);
  const outside = await mkdtemp(join(tmpdir(), 'gyblos-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const file = join(outside, 'config.toml');
  const sentinel = '# synthetic configuration\n';
  await writeFile(file, sentinel);
  const previous = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = outside;
    for (const flags of [[], ['--json']]) {
      const result = buyer(
        fixture.environment,
        ['agent', 'codex', '--write', ...flags],
        {
          HOME: join(fixture.directory, flags.length ? 'json' : 'human'),
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(await readFile(file, 'utf8'), sentinel);
      assert.deepEqual(await readdir(outside), ['config.toml']);
    }
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});
