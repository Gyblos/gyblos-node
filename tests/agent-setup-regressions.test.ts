// Agent configuration updates preserve user tables and keep synthetic credentials private at first write.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
  CODEX_MARKS,
  codexBlock,
  mergedCodexConfig,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

const ENDPOINT = {
  origin: 'http://127.0.0.1:4031',
  models: [{ id: 'qwen3-0.6b', maxOutputTokens: 10 }],
};
void test('adding a model refuses an outside profile collision without changing the file or creating a backup', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-collision-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const directory = join(home, '.codex');
  await promises.mkdir(directory);
  const file = join(directory, 'config.toml');
  const existing =
    codexBlock(ENDPOINT) +
    '\n[profiles."gyblos-gpt-oss-20b"]\nmodel = "user-model"\n';
  await promises.writeFile(file, existing, { mode: 0o600 });
  await assert.rejects(
    writeAgentFile(
      AGENT_TOOLS.CODEX,
      {
        ...ENDPOINT,
        models: [
          ...ENDPOINT.models,
          { id: 'gpt-oss-20b', maxOutputTokens: 20 },
        ],
      },
      home,
    ),
    { code: 'FILE' },
  );
  assert.equal(await promises.readFile(file, 'utf8'), existing);
  assert.deepEqual(await promises.readdir(directory), ['config.toml']);
});
void test('unrelated tables inside a managed block are refused instead of deleted', () => {
  const existing = codexBlock(ENDPOINT).replace(
    CODEX_MARKS.end,
    '[mcp_servers.user_added]\ncommand = "user-command"\n' + CODEX_MARKS.end,
  );
  assert.throws(() => mergedCodexConfig(ENDPOINT, existing), { code: 'FILE' });
});
void test('duplicate and non-standalone managed markers are refused', () => {
  const block = codexBlock(ENDPOINT);
  for (const existing of [
    block + '\n' + block,
    block.replace(CODEX_MARKS.start, '# prefix ' + CODEX_MARKS.start),
    block.replace(CODEX_MARKS.end, CODEX_MARKS.end + ' trailing'),
  ])
    assert.throws(() => mergedCodexConfig(ENDPOINT, existing), {
      code: 'FILE',
    });
});
void test('temporary merged files are private immediately after writing, before any later chmod', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-private-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const directory = join(home, '.pi/agent');
  await promises.mkdir(directory, { recursive: true });
  const file = join(directory, 'models.json');
  await promises.writeFile(
    file,
    '{"providers":{"other":{"apiKey":"synthetic-token"}}}',
    { mode: 0o600 },
  );
  execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict';
    import promises from 'node:fs/promises';
    import {syncBuiltinESMExports} from 'node:module';
    const original=promises.writeFile;let observed;
    promises.writeFile=async(...args)=>{await original(...args);if(typeof args[0]==='string'&&args[0].endsWith('.tmp'))observed=(await promises.stat(args[0])).mode&0o777;};
    syncBuiltinESMExports();
    const {writeAgentFile}=await import('@gyblos/node/agent-setup-host');
    await writeAgentFile('pi',JSON.parse(process.env.GYBLOS_TEST_ENDPOINT),process.env.GYBLOS_TEST_HOME);
    assert.equal(observed,0o600);
  `,
    ],
    {
      env: {
        PATH: process.env.PATH,
        GYBLOS_TEST_HOME: home,
        GYBLOS_TEST_ENDPOINT: JSON.stringify(ENDPOINT),
      },
      stdio: 'pipe',
    },
  );
  assert.equal(
    (await promises.stat(file + '.before-gyblos')).mode & 0o777,
    0o600,
  );
});
void test('new agent configuration files are private by default', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-new-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const result = await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  assert.equal((await promises.stat(result.path)).mode & 0o777, 0o600);
});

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

void test('an editor save made after a pi file was read is kept, the write is refused and leaves no backup', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-race-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const note = '// a manual edit\n';
  const originalRead = promises.readFile;
  let saved = false;
  t.mock.method(
    promises,
    'readFile',
    async (...args: Parameters<typeof originalRead>) => {
      const snapshot = await originalRead(...args);
      if (args[0] === path && !saved) {
        saved = true;
        await promises.appendFile(path, note);
      }
      return snapshot;
    },
  );
  syncBuiltinESMExports();
  const other = {
    ...ENDPOINT,
    models: [{ id: 'qwen3-0.6b', maxOutputTokens: 20 }],
  };
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, other, home), {
    code: AGENT_SETUP_CODES.FILE,
  });
  assert.match(await promises.readFile(path, 'utf8'), /a manual edit/);
  await assert.rejects(promises.stat(`${path}${AGENT_SETUP.backupSuffix}`), {
    code: 'ENOENT',
  });
});

void test('a Windows replacement retries a briefly locked rename before succeeding', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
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
  await writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home);
  assert.equal(calls, 3);
  assert.match(await promises.readFile(path, 'utf8'), /qwen3-0\.6b/);
});

void test('a Windows replacement gives up after a bounded number of locked renames', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => {
    if (platform) Object.defineProperty(process, 'platform', platform);
  });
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
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
    code: 'EPERM',
  });
  assert.ok(calls > 1 && calls <= 5, `renamed ${calls} times`);
});

void test('a locked rename is not retried outside Windows', async (t) => {
  const home = await promises.mkdtemp(join(tmpdir(), 'gyb-agent-rename-'));
  t.after(() => promises.rm(home, { recursive: true, force: true }));
  const path = agentFilePath(AGENT_TOOLS.PI, home, {});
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
  await assert.rejects(writeAgentFile(AGENT_TOOLS.PI, ENDPOINT, home), {
    code: 'EPERM',
  });
  assert.equal(calls, 1);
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

void test('managed marker text inside a TOML string cannot overwrite developer instructions', () => {
  const existing =
    "developer_instructions = '''\n" + codexBlock(ENDPOINT) + "\n'''\n";
  assert.throws(
    () =>
      mergedCodexConfig(
        { ...ENDPOINT, models: [{ id: 'another', maxOutputTokens: 2 }] },
        existing,
      ),
    { code: 'FILE' },
  );
});

void test('outside assignments cannot migrate from the old managed profile to a new model', () => {
  const existing = codexBlock(ENDPOINT) + '\napproval_policy = "never"\n';
  assert.throws(
    () =>
      mergedCodexConfig(
        { ...ENDPOINT, models: [{ id: 'another', maxOutputTokens: 2 }] },
        existing,
      ),
    { code: 'FILE' },
  );
});
