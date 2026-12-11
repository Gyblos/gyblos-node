import assert from 'node:assert/strict';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { FILE_MODES } from '@gyblos/config';
import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  agentFilePath,
} from '@gyblos/node/agent-setup';
import {
  writeAgentFile,
  writeClaudeCodeSettings,
} from '@gyblos/node/agent-setup-host';

import {
  asWindows,
  editorSavesAfterRead,
  restoreMocks,
} from './support/agent-writer-mocks';

const ENDPOINT = {
  origin: 'http://127.0.0.1:4031',
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 10 }],
};
const OTHER_ENDPOINT = {
  ...ENDPOINT,
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 20 }],
};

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

void test('Claude Code settings keep their inode on an unchanged rewrite', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-claude-same-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = join(home, 'settings.json');
  await writeClaudeCodeSettings(
    { ...ENDPOINT, keyFile: { path: join(home, 'claude.key') } },
    path,
  );
  const inode = (await promises.stat(path)).ino;
  await writeClaudeCodeSettings(
    { ...ENDPOINT, keyFile: { path: join(home, 'claude.key') } },
    path,
  );
  assert.equal((await promises.stat(path)).ino, inode);
});

void test('Claude Code settings refuse an editor save made after they were read', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-claude-race-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = join(home, 'settings.json');
  await writeClaudeCodeSettings(
    { ...ENDPOINT, keyFile: { path: join(home, 'claude.key') } },
    path,
  );
  editorSavesAfterRead(t, path, '// a manual edit\n');
  try {
    await assert.rejects(
      writeClaudeCodeSettings(
        { ...OTHER_ENDPOINT, keyFile: { path: join(home, 'claude.key') } },
        path,
      ),
      {
        code: AGENT_SETUP_CODES.FILE,
      },
    );
    assert.match(await promises.readFile(path, 'utf8'), /a manual edit/);
  } finally {
    restoreMocks(t);
  }
});

void test('a stale Codex profile identical to an earlier backup adds no new backup', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-dedupe-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
  const backups = (await promises.readdir(codexHome)).filter(
    (name) =>
      name.startsWith('gyblos-old.config.toml.') &&
      name.endsWith(AGENT_SETUP.backupSuffix),
  );
  assert.equal(backups.length, 1);
});

void test('a stale Codex profile backup listed but already gone does not fail the write', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-gone-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  const phantom = `gyblos-old.config.toml.00000000-0000-4000-8000-000000000000${AGENT_SETUP.backupSuffix}`;
  const originalReaddir = promises.readdir;
  t.mock.method(
    promises,
    'readdir',
    async (...args: Parameters<typeof originalReaddir>) => {
      const names = await originalReaddir(...args);
      return args[0] === codexHome ? [...names, phantom] : names;
    },
  );
  syncBuiltinESMExports();
  try {
    const result = await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.equal(result.removed?.length, 1);
  } finally {
    restoreMocks(t);
  }
});

void test('an editor save made while a stale profile is compared to an earlier backup is kept', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-late-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  const suffix = AGENT_SETUP.backupSuffix;
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  const earlierPath = join(
    codexHome,
    (await promises.readdir(codexHome)).find(
      (name) =>
        name.startsWith('gyblos-old.config.toml.') && name.endsWith(suffix),
    )!,
  );
  const originalRead = promises.readFile;
  t.mock.method(
    promises,
    'readFile',
    async (...args: Parameters<typeof originalRead>) => {
      const snapshot = await originalRead(...args);
      if (args[0] === earlierPath) {
        for (const name of await promises.readdir(codexHome))
          if (
            name.startsWith('gyblos-old.config.toml.') &&
            name.endsWith(suffix) &&
            join(codexHome, name) !== earlierPath
          )
            await promises.appendFile(join(codexHome, name), '# saved late\n');
      }
      return snapshot;
    },
  );
  syncBuiltinESMExports();
  try {
    const result = await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.deepEqual(result.profileBackups, [earlierPath]);
    assert.match(await originalRead(earlierPath, 'utf8'), /saved late/);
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

void test('a stale profile swapped for a link after it was read keeps the link target mode', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-swap-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  const stale = join(codexHome, 'gyblos-old.config.toml');
  const victim = join(home, 'victim.toml');
  await promises.writeFile(victim, await promises.readFile(stale, 'utf8'));
  await promises.chmod(victim, 0o644);
  const originalRead = promises.readFile;
  t.mock.method(
    promises,
    'readFile',
    async (...args: Parameters<typeof originalRead>) => {
      const snapshot = await originalRead(...args);
      if (args[0] === stale) {
        await promises.unlink(stale);
        await promises.symlink(victim, stale);
      }
      return snapshot;
    },
  );
  syncBuiltinESMExports();
  try {
    await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.equal((await promises.stat(victim)).mode & 0o777, 0o644);
  } finally {
    restoreMocks(t);
  }
});

void test('an earlier backup edited after it was compared is kept when a duplicate is removed', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-dedupe-race-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  const earlierPath = join(
    codexHome,
    (await promises.readdir(codexHome)).find(
      (name) =>
        name.startsWith('gyblos-old.config.toml.') &&
        name.endsWith(AGENT_SETUP.backupSuffix),
    )!,
  );
  editorSavesAfterRead(t, earlierPath, '# saved late\n');
  try {
    const result = await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.match(await promises.readFile(earlierPath, 'utf8'), /saved late/);
    assert.notDeepEqual(result.profileBackups, [earlierPath]);
  } finally {
    restoreMocks(t);
  }
});

void test('a Windows stale profile archive retries a briefly locked rename', async (t) => {
  const home = await promises.mkdtemp(
    join(tmpdir(), 'gyb-agent-archive-retry-'),
  );
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const two = {
    ...ENDPOINT,
    models: [
      { id: 'keep', maxOutputTokens: 10 },
      { id: 'old', maxOutputTokens: 10 },
    ],
  };
  const one = { ...ENDPOINT, models: [{ id: 'keep', maxOutputTokens: 10 }] };
  const codexHome = dirname(agentFilePath(AGENT_TOOLS.CODEX, home, {}));
  await writeAgentFile(AGENT_TOOLS.CODEX, two, home);
  const stale = join(codexHome, 'gyblos-old.config.toml');
  asWindows(t);
  const originalRename = promises.rename;
  let calls = 0;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (args[0] === stale) {
        calls += 1;
        if (calls <= 2)
          throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    const result = await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.equal(calls, 3);
    assert.equal(result.removed?.length, 1);
  } finally {
    restoreMocks(t);
  }
});
