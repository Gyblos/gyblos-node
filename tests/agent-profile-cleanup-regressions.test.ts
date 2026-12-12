// Profile cleanup preserves active names, manual edits and a complete result under concurrent writers.
// All coding-agent directories are synthetic children of disposable homes, never the user's settings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  AGENT_TOOLS,
  CODEX_MARKS,
  codexProfileText,
  type AgentEndpoint,
} from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';

function endpoint(...ids: string[]): AgentEndpoint {
  return {
    origin: 'http://127.0.0.1:4031',
    models: ids.map((id) => ({ id, maxOutputTokens: 10 })),
  };
}

async function isolatedHome(context: test.TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'agent-cleanup-regression-'));
  const originalDirectory = process.cwd();
  const originalHome = process.env.GYBLOS_HOME;
  const originalLabHome = process.env.GYBLOS_LAB_HOME;
  process.chdir(directory);
  process.env.GYBLOS_HOME = join(directory, 'product');
  process.env.GYBLOS_LAB_HOME = join(directory, 'lab');
  context.after(async () => {
    process.chdir(originalDirectory);
    if (originalHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = originalHome;
    if (originalLabHome === undefined) delete process.env.GYBLOS_LAB_HOME;
    else process.env.GYBLOS_LAB_HOME = originalLabHome;
    await rm(directory, { recursive: true, force: true });
  });
  return directory;
}

void test('case-only model changes retain the newly written active profile', async (context) => {
  const home = await isolatedHome(context);
  const probe = join(home, 'CaseProbe');
  await writeFile(probe, 'Synthetic filesystem capability probe');
  const insensitive = await stat(join(home, 'caseprobe')).then(
    () => true,
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return false;
      throw error;
    },
  );
  await rm(probe);
  if (!insensitive) {
    context.skip('case-insensitive filesystem required');
    return;
  }
  await writeAgentFile(AGENT_TOOLS.CODEX, endpoint('Qwen3'), home, {});
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('qwen3'),
    home,
    {},
  );
  const active = join(home, '.codex', 'gyblos-qwen3.config.toml');
  assert.match(await readFile(active, 'utf8'), /model = "qwen3"/);
  assert.deepEqual(result.removed ?? [], []);
});

void test('stale cleanup keeps a managed profile after manual field or comment edits', async (context) => {
  const home = await isolatedHome(context);
  await writeAgentFile(AGENT_TOOLS.CODEX, endpoint('keep', 'old'), home, {});
  const stale = join(home, '.codex', 'gyblos-old.config.toml');
  const original = await readFile(stale, 'utf8');
  const edited =
    original.replace('model = "old"', 'model = "my-custom-model"') +
    '# My manual note\n';
  await writeFile(stale, edited);
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('keep'),
    home,
    {},
  );
  assert.equal(await readFile(stale, 'utf8'), edited);
  assert.deepEqual(result.removed ?? [], []);
});

void test('concurrent successful writers leave one named profile, for the model the last writer chose', async (context) => {
  const home = await isolatedHome(context);
  const directory = join(home, '.codex');
  const original = fs.promises.readdir;
  let arrivals = 0;
  let release = () => {};
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const timers: ReturnType<typeof setTimeout>[] = [];
  context.mock.method(
    fs.promises,
    'readdir',
    async (...args: Parameters<typeof original>) => {
      if (args[0] === directory) {
        arrivals++;
        if (arrivals === 2) release();
        // A serialized writer is valid too: do not require the second scan before releasing the first.
        await Promise.race([
          barrier,
          new Promise<void>((resolve) => {
            timers.push(setTimeout(resolve, 1000));
          }),
        ]);
      }
      return original(...args);
    },
  );
  syncBuiltinESMExports();
  try {
    const results = await Promise.allSettled([
      writeAgentFile(AGENT_TOOLS.CODEX, endpoint('alpha'), home, {}),
      writeAgentFile(AGENT_TOOLS.CODEX, endpoint('beta'), home, {}),
    ]);
    assert.equal(arrivals, 2);
    assert.deepEqual(
      results.map((result) => result.status),
      ['fulfilled', 'fulfilled'],
    );
    const active = (await readdir(directory)).filter((name) =>
      /^gyblos-(alpha|beta)\.config\.toml$/.test(name),
    );
    assert.equal(active.length, 1, 'the final writer keeps its named profile');
    const id = active[0]!.slice('gyblos-'.length, -'.config.toml'.length);
    assert.match(
      await readFile(join(directory, active[0]!), 'utf8'),
      new RegExp(`^model = "${id}"$`, 'm'),
    );
  } finally {
    release();
    for (const timer of timers) clearTimeout(timer);
    context.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

function managedDefault(model: string) {
  return codexProfileText(
    [
      CODEX_MARKS.profile,
      'model_provider = "gyblos"',
      `model = "${model}"`,
      'web_search = "disabled"',
      '',
    ].join('\n'),
  );
}

void test('a default profile from an earlier release, gyblos.config.toml, is removed when unedited', async (context) => {
  const home = await isolatedHome(context);
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { recursive: true });
  const earlier = join(codexHome, 'gyblos.config.toml');
  await writeFile(earlier, managedDefault('qwen3-0.6b'));
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('qwen3-0.6b'),
    home,
    {},
  );
  assert.ok(result.removed?.includes(earlier));
  await assert.rejects(stat(earlier), /ENOENT/);
});

void test('a gyblos.config.toml the user wrote, without the Gyblos marker, is never removed', async (context) => {
  const home = await isolatedHome(context);
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { recursive: true });
  const own = join(codexHome, 'gyblos.config.toml');
  await writeFile(own, 'model = "mine"\n');
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('qwen3-0.6b'),
    home,
    {},
  );
  assert.deepEqual(result.removed ?? [], []);
  assert.equal(await readFile(own, 'utf8'), 'model = "mine"\n');
});

void test('a gyblos.config.toml that is a link is never removed', async (context) => {
  const home = await isolatedHome(context);
  const codexHome = join(home, '.codex');
  await writeAgentFile(AGENT_TOOLS.CODEX, endpoint('qwen3-0.6b'), home, {});
  const link = join(codexHome, 'gyblos.config.toml');
  await symlink(join(codexHome, 'config.toml'), link);
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('qwen3-0.6b'),
    home,
    {},
  );
  assert.deepEqual(result.removed ?? [], []);
  assert.ok((await lstat(link)).isSymbolicLink());
});

void test('an edited default profile is kept with its edits', async (context) => {
  const home = await isolatedHome(context);
  const codexHome = join(home, '.codex');
  await mkdir(codexHome, { recursive: true });
  const edited = managedDefault('qwen3-0.6b') + '# my note\n';
  await writeFile(join(codexHome, 'gyblos.config.toml'), edited);
  const result = await writeAgentFile(
    AGENT_TOOLS.CODEX,
    endpoint('qwen3-0.6b'),
    home,
    {},
  );
  assert.deepEqual(result.removed ?? [], []);
  assert.equal(
    await readFile(join(codexHome, 'gyblos.config.toml'), 'utf8'),
    edited,
  );
});
