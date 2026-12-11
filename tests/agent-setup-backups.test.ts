import assert from 'node:assert/strict';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  agentFilePath,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';

import {
  editorSavesAfterRead,
  ENDPOINT,
  OTHER_ENDPOINT,
  restoreMocks,
} from './support/agent-writer-mocks';

void test('a backup of a readable config is private, not a copy of the original mode', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-mode-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  await promises.chmod(path, 0o644);
  await writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home);
  const backup = `${path}${AGENT_SETUP.backupSuffix}`;
  assert.equal(
    (await promises.stat(backup)).mode & 0o777,
    FILE_MODES.privateFile,
  );
});

void test('a directory at the backup name refuses the write and leaves the file unchanged', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-backup-dir-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const before = await promises.readFile(path, 'utf8');
  await promises.mkdir(`${path}${AGENT_SETUP.backupSuffix}`);
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.equal(await promises.readFile(path, 'utf8'), before);
});

void test('a failing removal of a backup never replaces the refusal', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-cleanup-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  editorSavesAfterRead(t, path, '// a manual edit\n');
  const originalRm = promises.rm;
  t.mock.method(
    promises,
    'rm',
    async (...args: Parameters<typeof originalRm>) => {
      if (String(args[0]).endsWith(AGENT_SETUP.backupSuffix))
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return originalRm(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
  } finally {
    restoreMocks(t);
  }
});

void test('a backup stays private even when changing its permissions fails', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-chmod-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  await promises.chmod(path, 0o644);
  const backup = `${path}${AGENT_SETUP.backupSuffix}`;
  const originalChmod = promises.chmod;
  t.mock.method(
    promises,
    'chmod',
    async (...args: Parameters<typeof originalChmod>) => {
      if (args[0] === backup)
        throw Object.assign(new Error('denied'), { code: 'EPERM' });
      return originalChmod(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home);
    assert.equal(
      (await promises.stat(backup)).mode & 0o777,
      FILE_MODES.privateFile,
    );
  } finally {
    restoreMocks(t);
  }
});

void test('a link at the backup name refuses the write and leaves the victim unchanged', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-backup-link-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const before = await promises.readFile(path, 'utf8');
  const victim = join(home, 'victim.txt');
  await promises.writeFile(victim, 'keep me\n');
  await promises.symlink(victim, `${path}${AGENT_SETUP.backupSuffix}`);
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.equal(await promises.readFile(path, 'utf8'), before);
  assert.equal(await promises.readFile(victim, 'utf8'), 'keep me\n');
});

void test('a first-copy backup that fails while being written leaves no backup behind', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-partial-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const before = await promises.readFile(path, 'utf8');
  const backup = `${path}${AGENT_SETUP.backupSuffix}`;
  const originalWrite = promises.writeFile;
  t.mock.method(
    promises,
    'writeFile',
    async (...args: Parameters<typeof originalWrite>) => {
      if (args[0] === backup) {
        await originalWrite(backup, before.slice(0, 10), {
          flag: 'wx',
          mode: FILE_MODES.privateFile,
        });
        throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
      }
      return originalWrite(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
      code: 'ENOSPC',
    });
  } finally {
    restoreMocks(t);
  }
  await assert.rejects(promises.stat(backup), { code: 'ENOENT' });
  assert.equal(await promises.readFile(path, 'utf8'), before);
  await writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home);
  assert.equal(await promises.readFile(backup, 'utf8'), before);
});

void test('a hard link at the backup name refuses the write and leaves the victim unchanged', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-backup-hard-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const before = await promises.readFile(path, 'utf8');
  const victim = join(home, 'victim.txt');
  await promises.writeFile(victim, 'keep me\n');
  await promises.link(victim, `${path}${AGENT_SETUP.backupSuffix}`);
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.equal(await promises.readFile(path, 'utf8'), before);
  assert.equal(await promises.readFile(victim, 'utf8'), 'keep me\n');
});
