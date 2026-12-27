import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  readdir,
  readFile,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import { ROLE_FILES } from '@gyblos/config/home';
import { publicRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { PROCESS_LOCK } from '@gyblos/runtime/constants';

import { eachCut, support, withHome } from './support/cut-process';
import { leaveLock, leaveOldLock } from './support/left-lock';
import { NATIVE_CAPABILITY } from './support/native-runtime';
import { roleFile, roleKeyPaths, setupIn } from './support/role-setups';

const OPTIONS = { skip: NATIVE_CAPABILITY.bindingSkip };
const ROLES = Object.values(P2P_ROLES);

async function age(paths: string[]) {
  const time = new Date(Date.now() - PROCESS_LOCK.emptyGraceMs - 1_000);
  for (const path of paths)
    if ((await stat(path).catch(() => undefined))?.size === 0)
      await utimes(path, time, time);
}
const makeFolder = (path: string) =>
  mkdir(dirname(path), { recursive: true, mode: FILE_MODES.privateDirectory });

for (const role of ROLES)
  for (const links of [true, false])
    void test(
      `a ${role} setup killed at any step can be repeated and keeps every key already named, ${links ? 'with' : 'without'} hard links`,
      OPTIONS,
      () =>
        eachCut(role, {
          links,
          check: async (home, step) => {
            const named = await readFile(
              roleFile(home, role, ROLE_FILES.roleConfig),
              'utf8',
            ).catch(() => undefined);
            const paths = roleKeyPaths(home, role);
            const before = await Promise.all(
              paths.map((path) =>
                readFile(path, 'utf8').catch(() => undefined),
              ),
            );
            if (links) assert.ok(!before.includes(''), `empty key at ${step}`);
            else await age(paths);
            const config = await setupIn(home, role);
            if (named) assert.equal(config.nodeId, JSON.parse(named).nodeId);
            for (const [index, path] of paths.entries())
              if (before[index])
                assert.equal(await readFile(path, 'utf8'), before[index]);
            assert.equal((await publicRole(role)).nodeId, config.nodeId);
            const used = await Promise.all(
              paths.map((path) => readFile(path, 'utf8')),
            );
            const folder = dirname(paths[0]!);
            for (const name of await readdir(folder))
              if (name.endsWith('.tmp'))
                assert.ok(
                  !used.includes(await readFile(join(folder, name), 'utf8')),
                  `second copy of a used key at ${step}`,
                );
          },
        }),
    );

void test(
  'an empty key an earlier version left is replaced by a new one',
  OPTIONS,
  () =>
    withHome(async (home) => {
      for (const role of ROLES)
        for (const [index, path] of roleKeyPaths(home, role).entries()) {
          const own = `${home}/${role}-${index}`;
          const left = path.replace(home, own);
          await makeFolder(left);
          await leaveOldLock(left);
          await setupIn(own, role);
          assert.ok((await stat(left)).size > 0);
          assert.deepEqual(
            (await readdir(dirname(left))).sort(),
            [
              ...roleKeyPaths(own, role).map((name) => basename(name)),
              ROLE_FILES.roleConfig,
            ].sort(),
          );
        }
    }),
);

void test(
  'a key file that is recent, open elsewhere or not empty is never replaced',
  OPTIONS,
  () =>
    withHome(async (home) => {
      const [path = ''] = roleKeyPaths(home, P2P_ROLES.SELLER);
      await makeFolder(path);
      await leaveLock(path, '');
      await assert.rejects(setupIn(home, P2P_ROLES.SELLER), /Invalid role key/);
      assert.equal((await stat(path)).size, 0);

      await age([path]);
      const { ino } = await stat(path);
      const child = support('process-lock-open.ts', path);
      try {
        await new Promise((resolve) => child.stdout.once('data', resolve));
        await assert.rejects(setupIn(home, P2P_ROLES.SELLER));
        assert.equal((await stat(path)).ino, ino);
      } finally {
        const closed = new Promise((resolve) => child.once('close', resolve));
        child.stdin.end();
        await closed;
      }

      for (const text of ['[1,2', '[]', ' ']) {
        await leaveOldLock(path, text);
        await assert.rejects(
          setupIn(home, P2P_ROLES.SELLER),
          /Invalid role key/,
        );
        assert.equal(await readFile(path, 'utf8'), text);
      }
    }),
);

void test('a key with a second name of its own is still refused', OPTIONS, () =>
  withHome(async (home) => {
    await setupIn(home, P2P_ROLES.BUYER);
    const [path = ''] = roleKeyPaths(home, P2P_ROLES.BUYER);
    const kept = `${home}/kept`;
    await mkdir(kept);
    const copy = path.replace(home, kept);
    await makeFolder(copy);
    await writeFile(copy, await readFile(path), {
      mode: FILE_MODES.privateFile,
    });
    await link(copy, `${copy}.copy`);
    await assert.rejects(setupIn(kept, P2P_ROLES.BUYER), /permissions/);
    assert.equal((await stat(copy)).nlink, 2);
  }),
);

void test('setups running at once agree on the same keys', OPTIONS, () =>
  withHome(async (home) => {
    for (const role of ROLES) {
      const configs = await Promise.all(
        Array.from({ length: 5 }, () => setupIn(home, role)),
      );
      for (const config of configs) assert.deepEqual(config, configs[0]);
      assert.equal((await publicRole(role)).nodeId, configs[0]?.nodeId);
    }
  }),
);
