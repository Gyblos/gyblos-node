import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { updateCommand } from '@gyblos/node-app/cli-self-update';
import { remindUpdate } from '@gyblos/node-app/cli-update-reminder';

import {
  CURRENT,
  fake,
  KEY,
  LATEST,
  released,
  switchCurrent,
  withHome,
} from './support/self-update-fixture';

void test('update refuses a signature switch other than 0 or 1 before downloading anything', () =>
  withHome(async (home, output) => {
    const update = fake();
    const code = await updateCommand(
      'seller',
      [],
      {
        env: released(home, { GYBLOS_REQUIRE_SIGNATURE: 'yes' }),
        cwd: home,
        ...output,
      },
      update.system,
    );
    assert.equal(code, 1);
    assert.match(
      output.err.join(''),
      /GYBLOS_REQUIRE_SIGNATURE must be 0 or 1/,
    );
    assert.deepEqual(update.fetched, []);
    assert.deepEqual(update.runs, []);
  }));

void test('update refuses an installer that did not arrive over HTTPS', () =>
  withHome(async (home, output) => {
    const update = fake({ insecure: true });
    const code = await updateCommand(
      'seller',
      [],
      { env: released(home), cwd: home, ...output },
      update.system,
    );
    assert.equal(code, 1);
    assert.match(output.err.join(''), /could not download install\.sh/);
    assert.deepEqual(update.runs, []);
  }));

void test('update inside the seller container reads the network from GYBLOS_CONFIG', () =>
  withHome(async (home, output) => {
    const config = join(home, '..', 'config');
    await mkdir(config);
    await writeFile(
      join(config, 'config.toml'),
      'version = 1\n\n[node]\nnetwork = "mainnet"\n',
    );
    const update = fake();
    const code = await updateCommand(
      'seller',
      [],
      {
        env: released(home, {
          GYBLOS_CONTAINER: '1',
          GYBLOS_CONFIG: join(config, 'config.toml'),
        }),
        cwd: home,
        ...output,
      },
      update.system,
    );
    assert.equal(code, 1);
    assert.match(
      output.err.join(''),
      /`sh install\.sh --network mainnet update`/,
    );
  }));

void test('the reminder asks nothing while the home does not exist yet', () =>
  withHome(async (home) => {
    let asked = 0;
    const lines: string[] = [];
    await remindUpdate(
      'buyer',
      released(join(home, 'missing'), { GYBLOS_INSTALLED_BY: 'npm' }),
      home,
      {
        fetch: async () => {
          asked += 1;
          return new Response(JSON.stringify({ tag_name: `v${LATEST}` }));
        },
        now: () => 1,
        platform: 'linux',
        write: (text) => void lines.push(text),
      },
    );
    assert.equal(asked, 0);
    assert.deepEqual(lines, []);
    assert.notEqual(CURRENT, LATEST);
  }));

void test('seller update refuses an installer whose signature it cannot verify unless GYBLOS_REQUIRE_SIGNATURE=0', async () => {
  await withHome(async (home, output) => {
    const update = fake();
    assert.equal(
      await updateCommand(
        'seller',
        [],
        { env: released(home), cwd: home, ...output },
        update.system,
      ),
      1,
    );
    const error = output.err.join('');
    assert.match(
      error,
      /cosign is not installed, so the installer signature was not checked/,
    );
    assert.match(error, /GYBLOS_REQUIRE_SIGNATURE=0/);
    assert.deepEqual(update.runs, []);
    assert.equal(
      await readFile(join(home, 'seller', 'owner.json'), 'utf8'),
      KEY,
    );
  });
  await withHome(async (home, output) => {
    const update = fake({ onRun: switchCurrent(home) });
    assert.equal(
      await updateCommand(
        'seller',
        [],
        {
          env: released(home, { GYBLOS_REQUIRE_SIGNATURE: '0' }),
          cwd: home,
          ...output,
        },
        update.system,
      ),
      0,
      output.err.join(''),
    );
    assert.match(
      output.out.join(''),
      /cosign is not installed, so the installer signature was not checked/,
    );
    assert.equal(update.runs[0]!.command, 'sh');
  });
});
