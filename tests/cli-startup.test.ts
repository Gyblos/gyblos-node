import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const guard = `
import { registerHooks } from 'node:module';
Object.defineProperty(process.stdin, 'isTTY', {value:true});
registerHooks({
  load(url, context, next) {
    if (/[/]apps[/]node[/]src[/]cli-(doctor|init|promo|register|rpc|self-update|seller-name|service|status|validate|verify-github)\\.ts$/.test(url))
      throw new Error('unexpected command import: ' + url.split('/').pop());
    return next(url, context);
  }
});
`;

for (const args of [['--help'], ['logs', '--json']]) {
  void test(`${args.join(' ')} starts without loading seller operations`, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'gyb-cli-startup-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        'data:text/javascript,' + encodeURIComponent(guard),
        'apps/node/src/bin.ts',
        ...args,
      ],
      {
        env: { PATH: process.env.PATH, HOME: home, GYBLOS_HOME: home },
        encoding: 'utf8',
        timeout: 30000,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    if (args[0] === '--help') assert.match(result.stdout, /^Usage: gyblos /);
    else assert.equal(result.stdout, '');
  });
}
