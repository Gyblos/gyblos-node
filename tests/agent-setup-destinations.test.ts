import assert from 'node:assert/strict';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  agentFilePath,
  codexProfiles,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';
import { WINDOWS } from '@gyblos/runtime/private-mode';
import { paymentPathsArePrivate } from '@gyblos/runtime/windows-acl';

import { ENDPOINT, OTHER_ENDPOINT } from './support/agent-writer-mocks';

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-agent-target-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

void test('a linked Codex profile refuses publication before the main configuration or backup changes', async (t) => {
  const home = await fixture(t);
  const main = agentFilePath(AGENT_TOOLS.CODEX, home);
  await mkdir(dirname(main));
  const before = '# synthetic user settings\n';
  await writeFile(main, before);
  const profile = codexProfiles(ENDPOINT)[0]!;
  const target = join(home, 'outside.toml');
  await writeFile(target, profile.text);
  const path = join(dirname(main), profile.file);
  await symlink(target, path);
  await assert.rejects(
    writeAgentFile(AGENT_TOOLS.CODEX, OTHER_ENDPOINT, home),
    {
      code: AGENT_SETUP_CODES.FILE,
    },
  );
  assert.equal(await readFile(target, 'utf8'), profile.text);
  assert.equal(await readFile(main, 'utf8'), before);
  assert.ok((await lstat(path)).isSymbolicLink());
  assert.deepEqual((await readdir(dirname(main))).sort(), [
    'config.toml',
    profile.file,
  ]);
});

void test('agent publication refuses linked, dangling and multiply linked settings', async (t) => {
  for (const kind of ['symbolic', 'dangling', 'hard']) {
    const home = await fixture(t);
    const file = agentFilePath(AGENT_TOOLS.PI, home);
    await mkdir(dirname(file), { recursive: true });
    const target = join(home, 'outside.json');
    if (kind !== 'dangling') await writeFile(target, '{}');
    if (kind === 'hard') await link(target, file);
    else await symlink(target, file);
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    if (kind !== 'dangling') assert.equal(await readFile(target, 'utf8'), '{}');
    assert.deepEqual(await readdir(dirname(file)), ['models.json']);
  }
});

void test('a linked parent is refused before creating a tool directory', async (t) => {
  const home = await fixture(t);
  const outside = await fixture(t);
  await symlink(outside, join(home, '.pi'), 'dir');
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.deepEqual(await readdir(outside), []);
});

void test('new agent directories, merged settings and first backups are private', async (t) => {
  const home = await fixture(t);
  const first = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  if (!WINDOWS) await chmod(first.path, 0o644);
  const updated = await writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home);
  assert.ok(updated.backup);
  const directory = dirname(first.path);
  if (WINDOWS) {
    assert.ok(
      await paymentPathsArePrivate([directory, first.path, updated.backup]),
    );
    return;
  }
  assert.equal(
    (await lstat(directory)).mode & FILE_MODES.permissionMask,
    FILE_MODES.privateDirectory,
  );
  for (const path of [first.path, updated.backup])
    assert.equal(
      (await lstat(path)).mode & FILE_MODES.permissionMask,
      FILE_MODES.privateFile,
    );
});

void test(
  'agent setup rejects a directory writable by other accounts',
  { skip: WINDOWS },
  async (t) => {
    const home = await fixture(t);
    const folder = dirname(agentFilePath(AGENT_TOOLS.PI, home));
    await mkdir(folder, { recursive: true });
    await chmod(folder, 0o777);
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    assert.deepEqual(await readdir(folder), []);
  },
);

void test(
  'an unchanged setting is made private without broadening the first backup',
  { skip: WINDOWS },
  async (t) => {
    const home = await fixture(t);
    const first = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
    await chmod(first.path, 0o644);
    const same = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
    assert.ok(same.backup);
    for (const path of [same.path, same.backup])
      assert.equal(
        (await lstat(path)).mode & FILE_MODES.permissionMask,
        FILE_MODES.privateFile,
      );
  },
);

void test(
  'a readable first backup is preserved and blocks further changes',
  { skip: WINDOWS },
  async (t) => {
    const home = await fixture(t);
    const first = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
    const before = await readFile(first.path, 'utf8');
    const backup = first.path + AGENT_SETUP.backupSuffix;
    await writeFile(backup, 'synthetic backup');
    await chmod(backup, 0o644);
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    assert.equal(await readFile(first.path, 'utf8'), before);
    assert.equal(await readFile(backup, 'utf8'), 'synthetic backup');
  },
);

void test('stale cleanup leaves a multiply linked Codex profile alone', async (t) => {
  const home = await fixture(t);
  const first = await writeAgentFile(AGENT_TOOLS.CODEX, ENDPOINT, home);
  const profile = first.profiles![0]!;
  const outside = join(home, 'outside.toml');
  await link(profile, outside);
  const next = { ...ENDPOINT, models: [{ id: 'new', maxOutputTokens: 10 }] };
  await writeAgentFile(AGENT_TOOLS.CODEX, next, home);
  assert.equal(
    await readFile(profile, 'utf8'),
    await readFile(outside, 'utf8'),
  );
});

void test('invalid UTF-8 cannot silently change bytes in the first backup', async (t) => {
  const home = await fixture(t);
  const path = agentFilePath(AGENT_TOOLS.PI, home);
  await mkdir(dirname(path), { recursive: true });
  const original = Buffer.concat([
    Buffer.from('{"note":"'),
    Buffer.from([0xff]),
    Buffer.from('"}'),
  ]);
  await writeFile(path, original);
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.deepEqual(await readFile(path), original);
  assert.deepEqual(await readdir(dirname(path)), ['models.json']);
});
