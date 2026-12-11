import assert from 'node:assert/strict';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  AGENT_SETUP,
  AGENT_SETUP_CODES,
  AGENT_TOOLS,
  agentFilePath,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import {
  asPlatform,
  asWindows,
  editorSavesAfterRead,
  restoreMocks,
} from './support/agent-writer-mocks';

const ENDPOINT = {
  origin: 'http://127.0.0.1:4031',
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 10 }],
};

void test('rewriting an unchanged agent file keeps its inode', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-identical-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const first = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const inode = (await promises.stat(first.path)).ino;
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  assert.equal((await promises.stat(first.path)).ino, inode);
});

void test('OpenCode and pi writes refuse while another gyblos write holds the directory lock', async (t) => {
  for (const tool of [AGENT_TOOLS.OPENCODE, AGENT_TOOLS.PI]) {
    const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-lock-'));
    t.after(() => promises.rm(home, { recursive: true, force: true }));
    const path = agentFilePath(tool, home, {});
    await promises.mkdir(dirname(path), { recursive: true });
    const lock = await acquireProcessLock(
      join(dirname(path), AGENT_SETUP.writeLock),
    );
    try {
      await assert.rejects(writeAgentFile(tool, ENDPOINT, home), {
        code: AGENT_SETUP_CODES.FILE,
      });
      await assert.rejects(promises.stat(path), { code: 'ENOENT' });
    } finally {
      await lock.release();
    }
  }
});

const OTHER_ENDPOINT = {
  ...ENDPOINT,
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 20 }],
};

void test('an editor save made after a pi file was read is kept, the write is refused and leaves no backup', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-race-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  editorSavesAfterRead(t, path, '// a manual edit\n');
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    assert.match(await promises.readFile(path, 'utf8'), /a manual edit/);
    await assert.rejects(promises.stat(`${path}${AGENT_SETUP.backupSuffix}`), {
      code: 'ENOENT',
    });
  } finally {
    restoreMocks(t);
  }
});

void test('an editor save made after an unchanged pi file was read is kept, and the write is refused', async (t) => {
  const home = await promises.mkdtemp(
    join(tmpdir(), 'gyb-agent-identical-race-'),
  );
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  editorSavesAfterRead(t, path, '// a manual edit\n');
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    assert.match(await promises.readFile(path, 'utf8'), /a manual edit/);
  } finally {
    restoreMocks(t);
  }
});

void test('a Windows replacement refuses an editor save made during a retry, and keeps it', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-retry-race-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  asWindows(t);
  const originalRename = promises.rename;
  let calls = 0;
  const target = await promises.realpath(path);
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      const [, to] = args;
      if (to === target) {
        calls += 1;
        if (calls === 1) {
          await promises.appendFile(path, '// saved during a retry\n');
          throw Object.assign(new Error('locked'), { code: 'EPERM' });
        }
      }
      return originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, OTHER_ENDPOINT, home), {
      code: AGENT_SETUP_CODES.FILE,
    });
    assert.equal(calls, 1);
    assert.match(await promises.readFile(path, 'utf8'), /saved during a retry/);
  } finally {
    restoreMocks(t);
  }
});

void test('a Windows replacement retries a briefly locked rename before succeeding', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  asWindows(t);
  const originalRename = promises.rename;
  let calls = 0;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      const [, to] = args;
      if (to === path) {
        calls += 1;
        if (calls <= 2)
          throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
    assert.equal(calls, 3);
    assert.match(await promises.readFile(path, 'utf8'), /qwen3-0\.6b/);
  } finally {
    restoreMocks(t);
  }
});

void test('a Windows replacement gives up after a bounded number of locked renames', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  asWindows(t);
  const originalRename = promises.rename;
  let calls = 0;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (args[1] === path) {
        calls += 1;
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
      code: 'EPERM',
    });
    assert.equal(calls, AGENT_SETUP.renameAttempts);
  } finally {
    restoreMocks(t);
  }
});

void test('a locked rename is not retried outside Windows', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  asPlatform(t, 'linux');
  const originalRename = promises.rename;
  let calls = 0;
  t.mock.method(
    promises,
    'rename',
    async (...args: Parameters<typeof originalRename>) => {
      if (args[1] === path) {
        calls += 1;
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return originalRename(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
      code: 'EPERM',
    });
    assert.equal(calls, 1);
  } finally {
    restoreMocks(t);
  }
});
