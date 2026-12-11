// Desktop agents use exactly the shared generator and writer for the connected buyer's real model list.
import assert from 'node:assert/strict';
import {
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { desktopAgentPaths } from '@gyblos/config/home-desktop';
import {
  parseUsdcApiState,
  USDC_AGENT_ERRORS,
  USDC_API_ACTION,
  USDC_API_DIAGNOSTIC_CODES,
  USDC_API_DIAGNOSTIC_PHASES,
  USDC_API_DIAGNOSTICS,
} from '@gyblos/desktop/usdc-api-model';
import {
  AGENT_TOOLS,
  agentFilePath,
  agentKeyCommand,
  agentKeyShell,
  codexProfiles,
} from '@gyblos/node/agent-setup';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { paymentPathsArePrivate } from '@gyblos/runtime/windows-acl';

import { desktopAgentFixture } from './support/desktop-agent';
import { runShellLine } from './support/shell-line';

const POSIX = process.platform !== 'win32';
const written = (tool: string, path: string) =>
  tool === AGENT_TOOLS.OPENCODE
    ? path.replaceAll('\\', '/')
    : JSON.stringify(path).slice(1, -1);
const secretOf = async (f: Awaited<ReturnType<typeof desktopAgentFixture>>) => {
  const copied = await f.run(USDC_API_ACTION.COPY_KEY);
  assert.equal(copied.error, null);
  const secret = f.copied.at(-1);
  assert.match(secret ?? '', /^gyb_[A-Za-z0-9_-]{43}$/);
  return secret!;
};
const createKey = async (
  f: Awaited<ReturnType<typeof desktopAgentFixture>>,
  name: string,
) => {
  const before = new Set(
    (await f.run(USDC_API_ACTION.STATUS)).snapshot?.keys.map((key) => key.id),
  );
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name,
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => !before.has(key.id))?.id;
  assert.ok(id);
  return id;
};

void test('desktop connects each tool with a private key file that no configuration file contains', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const secret = await secretOf(f);
  const paths = desktopAgentPaths(f.files.profile);
  for (const tool of Object.values(AGENT_TOOLS)) {
    const result = await f.run(USDC_API_ACTION.WRITE_AGENT, tool);
    assert.equal(result.error, null, tool);
    assert.doesNotThrow(() => parseUsdcApiState(result));
    const keyFile = paths.key(tool, f.id);
    assert.equal(result.setup?.keyFile, keyFile);
    assert.equal(await readFile(keyFile, 'utf8'), secret);
    if (POSIX) {
      assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
      assert.equal((await stat(paths.directory)).mode & 0o777, 0o700);
    } else
      assert.equal(
        await paymentPathsArePrivate([paths.directory, keyFile]),
        true,
      );
    const settings = await readFile(result.setup!.path, 'utf8');
    assert.ok(!settings.includes(secret), tool);
    assert.doesNotMatch(settings, /gyb_[A-Za-z0-9_-]{43}|GYBLOS_API_KEY/);
    assert.ok(settings.includes(written(tool, keyFile)), tool);
    const shown = JSON.stringify(result);
    assert.ok(!shown.includes(secret));
    assert.doesNotMatch(shown, /gyb_[A-Za-z0-9_-]{43}/);
  }
  assert.equal(f.generations(), 0);
});

void test('each tool settings file references the key file the way that tool reads it', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const keyFile = (tool: (typeof AGENT_TOOLS)[keyof typeof AGENT_TOOLS]) => ({
    path: paths.key(tool, f.id),
    ...(f.files.powershell ? { powershell: f.files.powershell } : {}),
  });
  const write = async (tool: (typeof AGENT_TOOLS)[keyof typeof AGENT_TOOLS]) =>
    (await f.run(USDC_API_ACTION.WRITE_AGENT, tool)).setup!;
  const opencode = JSON.parse(
    await readFile((await write(AGENT_TOOLS.OPENCODE)).path, 'utf8'),
  );
  assert.equal(
    opencode.provider.gyblos.options.apiKey,
    `{file:${POSIX ? paths.key(AGENT_TOOLS.OPENCODE, f.id) : paths.key(AGENT_TOOLS.OPENCODE, f.id).replaceAll('\\', '/')}}`,
  );
  const pi = JSON.parse(
    await readFile((await write(AGENT_TOOLS.PI)).path, 'utf8'),
  );
  assert.equal(
    pi.providers.gyblos.apiKey,
    `!${agentKeyShell(keyFile(AGENT_TOOLS.PI))}`,
  );
  const codex = await write(AGENT_TOOLS.CODEX);
  const config = await readFile(codex.path, 'utf8');
  const auth = agentKeyCommand(keyFile(AGENT_TOOLS.CODEX));
  assert.ok(
    config.includes(
      `[model_providers.gyblos.auth]\ncommand = ${JSON.stringify(auth.command)}\nargs = [${auth.args.map((arg) => JSON.stringify(arg)).join(', ')}]\n`,
    ),
  );
  assert.doesNotMatch(config, /env_key|requires_openai_auth|bearer_token/);
  assert.deepEqual(
    codex.profiles,
    codexProfiles({
      origin: f.origin,
      models: f.models.map((model) => ({
        id: model.id,
        maxOutputTokens: model.maxTokens,
      })),
    }).map((profile) => join(f.environment.CODEX_HOME, profile.file)),
  );
  const claude = await write(AGENT_TOOLS.CLAUDE_CODE);
  assert.equal(claude.path, paths.claudeSettings);
  assert.equal(claude.command, `claude --settings "${paths.claudeSettings}"`);
  const settings = JSON.parse(await readFile(claude.path, 'utf8'));
  assert.equal(
    settings.apiKeyHelper,
    agentKeyShell(keyFile(AGENT_TOOLS.CLAUDE_CODE)),
  );
  assert.equal(settings.env.ANTHROPIC_BASE_URL, f.origin);
  assert.equal(settings.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(settings.env.ANTHROPIC_AUTH_TOKEN, undefined);
  await assert.rejects(stat(join(f.home, '.claude')));
});

void test('the pi key command authenticates with the local buyer', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const result = await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const pi = JSON.parse(await readFile(result.setup!.path, 'utf8'));
  const command = String(pi.providers.gyblos.apiKey).slice(1);
  const token = (await runShellLine(command)).trim();
  const response = await fetch(new URL('/v1/models', f.origin), {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
});

void test('desktop keeps existing settings and the first backup when it connects again', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const path = agentFilePath(AGENT_TOOLS.PI, f.home, f.environment);
  const original = '{"providers":{"personal":{"api":"other"}}}\n';
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, original, { mode: 0o600 });
  for (const _ of [1, 2]) {
    const written = await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
    assert.equal(written.error, null);
    assert.equal(written.setup?.path, path);
  }
  assert.equal(await readFile(`${path}.before-gyblos`, 'utf8'), original);
  if (POSIX) assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.match(await readFile(path, 'utf8'), /personal/);
  assert.match(await readFile(path, 'utf8'), /synthetic-other/);
});

void test('connecting a tool with another key replaces its key file', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const other = await createKey(f, 'Second key');
  const result = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.OPENCODE,
    other,
  );
  assert.equal(result.error, null);
  assert.deepEqual(
    (await readdir(paths.directory)).sort(),
    [
      `${f.id}.key`,
      `${other}.key`,
      `opencode-${other}.key`,
      `pi-${f.id}.key`,
    ].sort(),
  );
  assert.ok(
    (await readFile(result.setup!.path, 'utf8')).includes(
      written(AGENT_TOOLS.OPENCODE, paths.key(AGENT_TOOLS.OPENCODE, other)),
    ),
  );
});

void test('revoking a key removes every key file that holds it', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const other = await createKey(f, 'Kept key');
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.CLAUDE_CODE);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI, other);
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  assert.deepEqual(
    (await readdir(paths.directory)).sort(),
    [`${other}.key`, `pi-${other}.key`].sort(),
  );
});

void test('creating a key writes its private key file at once, owner-only, holding only the secret', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const keyFile = paths.stored(f.id);
  const secret = await secretOf(f);
  assert.equal(await readFile(keyFile, 'utf8'), secret);
  const status = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(JSON.stringify(status).includes(secret), false);
  if (POSIX) {
    assert.equal((await stat(keyFile)).mode & 0o777, 0o600);
    assert.equal((await stat(paths.directory)).mode & 0o777, 0o700);
  } else
    assert.equal(
      await paymentPathsArePrivate([paths.directory, keyFile]),
      true,
    );
  assert.deepEqual(await readdir(paths.directory), [`${f.id}.key`]);
});

void test('revoking a key deletes the key file written when it was created', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const keyFile = desktopAgentPaths(f.files.profile).stored(f.id);
  await stat(keyFile);
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  await assert.rejects(stat(keyFile));
});

void test('a key whose file cannot be saved at creation stays connectable, reports it once and never leaks the secret', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const output: string[] = [];
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const)
    t.mock.method(console, name, (...args: unknown[]) => {
      output.push(args.map(String).join(' '));
    });
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Blocked key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  assert.equal(created.error, USDC_AGENT_ERRORS.KEY_FILE);
  assert.equal(created.copyable.includes(id), true);
  await f.run(USDC_API_ACTION.COPY_KEY, undefined, id);
  const secret = f.copied.at(-1) ?? '';
  assert.match(secret, /^gyb_[A-Za-z0-9_-]{43}$/);
  assert.equal(JSON.stringify(created).includes(secret), false);
  assert.equal(output.join('\n').includes(secret), false);
  const blocked = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(blocked.error, null);
  await rm(paths.directory);
  const polled = await f.host.run(f.event, [
    { action: USDC_API_ACTION.STATUS },
  ]);
  assert.equal(polled.error, null);
  await assert.rejects(stat(paths.stored(id)));
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.PI,
    id,
  );
  assert.equal(connected.error, null);
  assert.equal(await readFile(paths.stored(id), 'utf8'), secret);
  assert.equal(output.join('\n').includes(secret), false);
});

void test('a key created in the app connects after a restart from its own key file, and a key whose file is gone is refused', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const secret = await secretOf(f);
  const other = await createKey(f, 'Saved key');
  const restarted = f.restart();
  t.after(() => restarted.close());
  const again = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CODEX,
    f.id,
    restarted,
  );
  assert.equal(again.error, null);
  assert.equal(await readFile(again.setup!.keyFile, 'utf8'), secret);
  await rm(desktopAgentPaths(f.files.profile).stored(other));
  const refused = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.OPENCODE,
    other,
    restarted,
  );
  assert.equal(refused.error, USDC_AGENT_ERRORS.KEY_MISSING);
  assert.equal(refused.setup, undefined);
  await assert.rejects(
    stat(desktopAgentPaths(f.files.profile).key(AGENT_TOOLS.OPENCODE, other)),
  );
});

void test('revoking a key keeps removing its other key files when one cannot be removed', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const [blocked] = (await readdir(paths.directory)).sort();
  assert.ok(blocked);
  await rm(join(paths.directory, blocked));
  await mkdir(join(paths.directory, blocked));
  const revoked = await f.run(USDC_API_ACTION.REVOKE);
  assert.equal(revoked.error, null);
  assert.deepEqual(await readdir(paths.directory), [blocked]);
});

void test('connecting reads a key from its tool file when the key own file cannot be read', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  const secret = await secretOf(f);
  await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.PI);
  const restarted = f.restart();
  t.after(() => restarted.close());
  await rm(paths.stored(f.id));
  await mkdir(paths.stored(f.id));
  const connected = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CODEX,
    f.id,
    restarted,
  );
  assert.equal(connected.error, null);
  assert.equal(await readFile(connected.setup!.keyFile, 'utf8'), secret);
});

void test('a key file that cannot be saved reports one content-free record for the failed save', async (t) => {
  const records: DiagnosticRecord[] = [];
  const f = await desktopAgentFixture({
    sink: (record) => records.push(record),
  });
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Unsaved key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  await f.run(USDC_API_ACTION.COPY_KEY, undefined, id);
  const secret = f.copied.at(-1) ?? '';
  assert.match(secret, /^gyb_[A-Za-z0-9_-]{43}$/);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.ok(record);
  assert.equal(record.component, USDC_API_DIAGNOSTICS.component);
  assert.equal(record.operation, USDC_API_DIAGNOSTICS.operation);
  assert.equal(record.phase, USDC_API_DIAGNOSTIC_PHASES.STORE);
  assert.equal(record.code, USDC_API_DIAGNOSTIC_CODES.KEY_FILE_STORE_FAILED);
  const text = JSON.stringify(records);
  assert.equal(text.includes(secret), false);
  assert.equal(text.includes(f.home), false);
});

void test('a refused settings file leaves no new key file behind', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const path = agentFilePath(AGENT_TOOLS.OPENCODE, f.home, f.environment);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, '{ // comment\n}\n');
  const result = await f.run(USDC_API_ACTION.WRITE_AGENT, AGENT_TOOLS.OPENCODE);
  assert.equal(result.error, USDC_AGENT_ERRORS.FILE);
  assert.deepEqual(
    await readdir(desktopAgentPaths(f.files.profile).directory),
    [`${f.id}.key`],
  );
});

void test('one app-created key switches between the buyer models through the shared Responses endpoint', async (t) => {
  const f = await desktopAgentFixture({ inference: true });
  t.after(() => f.close());
  const token = await secretOf(f);
  for (const model of f.models) {
    const response: Response = await fetch(new URL('/v1/responses', f.origin), {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: model.id,
        input: 'synthetic',
        max_output_tokens: 8,
      }),
    });
    assert.equal(response.status, 200);
    const result: unknown = await response.json();
    assert.ok(
      result &&
        typeof result === 'object' &&
        'model' in result &&
        'status' in result,
    );
    assert.equal(result.model, model.id);
    assert.equal(result.status, 'completed');
  }
  assert.equal(f.generations(), 2);
});

void test('the renderer accepts only the Claude Code command for its own settings file', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const result = await f.run(
    USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.CLAUDE_CODE,
  );
  assert.doesNotThrow(() => parseUsdcApiState(result));
  for (const command of [
    `claude --settings ${result.setup!.path}`,
    `claude --settings "${result.setup!.path}"; rm -rf ~`,
  ])
    assert.throws(() =>
      parseUsdcApiState({ ...result, setup: { ...result.setup, command } }),
    );
});
