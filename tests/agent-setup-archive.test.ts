import assert from 'node:assert/strict';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  AGENT_SETUP,
  AGENT_TOOLS,
  agentFilePath,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';

import {
  asWindows,
  editorSavesAfterRead,
  ENDPOINT,
  restoreMocks,
} from './support/agent-writer-mocks';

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
  const snapshot = await promises.readFile(earlierPath, 'utf8');
  editorSavesAfterRead(t, earlierPath, '# saved late\n');
  try {
    const result = await writeAgentFile(AGENT_TOOLS.CODEX, one, home);
    assert.match(await promises.readFile(earlierPath, 'utf8'), /saved late/);
    assert.equal(result.profileBackups?.length, 1);
    const detached = result.profileBackups?.[0];
    assert.ok(detached);
    assert.notEqual(detached, earlierPath);
    assert.equal(await promises.readFile(detached, 'utf8'), snapshot);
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

void test('a failed stale profile archive keeps its rename error when the backup cannot be removed', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-archive-rm-'));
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
  const originalRename = promises.rename;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (args[0] === stale)
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return originalRename(...args);
    },
  );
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
    await assert.rejects(writeAgentFile(AGENT_TOOLS.CODEX, one, home), {
      code: 'EACCES',
    });
  } finally {
    restoreMocks(t);
  }
});
