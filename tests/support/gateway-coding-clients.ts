import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { accessSync, constants, realpathSync } from 'node:fs';
import {
  copyFile,
  mkdir,
  mkdtempDisposable,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  agentFilePath,
  codexBlock,
  mergedAgentFile,
} from '@gyblos/node/agent-setup';

import { freePort } from './coding-agents/loopback';
import { realSandbox } from './coding-agents/real/sandbox';
import {
  AGENT_KEY_ENV,
  agentVersion,
  CODING_AGENTS,
  type CodingAgent,
} from './coding-agents/tools';

const sandbox = '/usr/bin/sandbox-exec';
const piEntry = '/node_modules/@earendil-works/pi-coding-agent/dist/cli.js';

interface Client {
  agent: CodingAgent;
  binary: string;
}

export function clients() {
  assert.equal(process.platform, 'darwin', 'Requires the macOS sandbox');
  accessSync(sandbox, constants.X_OK);
  const selected: Client[] = [];
  for (const agent of Object.values(CODING_AGENTS)) {
    const name = 'GYBLOS_SMOKE_' + agent.tool.toUpperCase();
    const binary = process.env[name];
    if (binary === undefined) continue;
    assert.ok(
      isAbsolute(binary) &&
        !binary.toLowerCase().split('/').includes('.local') &&
        !/["\\\r\n]/.test(binary),
      'Unsafe ' + name,
    );
    assert.ok(
      agent.tool === 'pi'
        ? binary.endsWith(piEntry)
        : basename(binary) === agent.bin,
      'Expected native executable or Pi CLI entry point for ' + name,
    );
    assert.ok(
      !realpathSync(binary).toLowerCase().split('/').includes('.local'),
      'Unsafe ' + name,
    );
    accessSync(binary, constants.X_OK);
    selected.push({ agent, binary });
  }
  assert.ok(
    selected.length,
    'Set GYBLOS_SMOKE_OPENCODE, GYBLOS_SMOKE_PI, GYBLOS_SMOKE_CODEX or GYBLOS_SMOKE_CLAUDE',
  );
  return selected;
}

interface Run extends Client {
  port: number;
  key: string;
  model: string;
  question: string;
  signal: AbortSignal;
}

function args({ agent: { tool }, model, question }: Run, port?: number) {
  switch (tool) {
    case 'opencode':
      return [
        'run',
        '--server',
        'http://127.0.0.1:' + port,
        '--model',
        'gyblos/' + model,
        question,
      ];
    case 'pi':
      return [
        '--print',
        '--no-session',
        '--no-tools',
        '--model',
        'gyblos/' + model,
        question,
      ];
    case 'codex':
      return [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--sandbox',
        'read-only',
        '--no-subagents',
        '--no-read-memories',
        '--web-search',
        'disabled',
        '--model',
        model,
        '--json',
        question,
      ];
    case 'claude':
      return [
        '--bare',
        '--print',
        '--output-format',
        'text',
        '--model',
        model,
        '--tools',
        '',
        '--disable-slash-commands',
        '--permission-mode',
        'dontAsk',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--mcp-config',
        '{"mcpServers":{}}',
        '--setting-sources',
        '',
        '--',
        question,
      ];
  }
}

async function environment({ agent, key, model, port }: Run, root: string) {
  const home = join(root, 'home');
  const tmp = join(root, 'tmp');
  await mkdir(home);
  await mkdir(tmp);
  const origin = 'http://127.0.0.1:' + port;
  const env = {
    HOME: home,
    TMPDIR: tmp,
    PATH: '/usr/bin:/bin',
    SHELL: '/bin/sh',
    TERM: 'dumb',
    LANG: 'en_US.UTF-8',
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    GYBLOS_HOME: join(home, 'node'),
    GYBLOS_LAB_HOME: join(home, 'lab'),
    NO_PROXY: '127.0.0.1,localhost',
    npm_config_offline: 'true',
    ...agent.env,
  };
  const { tool } = agent;
  if (tool === 'claude')
    return {
      ...env,
      CLAUDE_CODE_TMPDIR: tmp,
      CLAUDE_CONFIG_DIR: join(home, '.claude'),
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: '1',
      ANTHROPIC_BASE_URL: origin,
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
      CLAUDE_CODE_MAX_CONTEXT_TOKENS: '52428',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '4096',
      CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1',
      ANTHROPIC_AUTH_TOKEN: key,
      MAX_RETRIES: '0',
    };
  const settings = {
    ...env,
    [AGENT_KEY_ENV]: key,
    CODEX_HOME: join(home, 'codex'),
    PI_CODING_AGENT_DIR: join(home, 'pi'),
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
    OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
    OPENCODE_PASSWORD: randomUUID(),
  };
  const file = agentFilePath(tool, home, settings);
  const endpoint = {
    origin,
    models: [{ id: model, contextTokens: 32768, maxOutputTokens: 256 }],
    tokenEnv: AGENT_KEY_ENV,
  };
  const content =
    tool === 'codex'
      ? 'model_provider="gyblos"\ncheck_for_update_on_startup=false\nanalytics.enabled=false\nfeedback.enabled=false\n' +
        codexBlock(endpoint)
      : mergedAgentFile(
          tool,
          endpoint,
          tool === 'opencode' ? '{"update":"disable"}' : undefined,
        );
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode: 0o600 });
  return settings;
}

export async function runClient(input: Run) {
  const { agent, binary, port, signal } = input;
  await using folder = await mkdtempDisposable('/private/tmp/gyblos-cli-');
  const root = folder.path;
  const cwd = join(root, 'job');
  await mkdir(cwd);
  const env = await environment(input, root);
  const serverPort = agent.ownServer ? await freePort() : undefined;
  const pi = agent.tool === 'pi';
  const program = pi ? process.execPath : join(root, agent.bin);
  if (!pi) await copyFile(binary, program);
  const modules = pi
    ? realpathSync(join(binary.slice(0, -piEntry.length), 'node_modules'))
    : undefined;
  if (modules)
    assert.ok(
      basename(modules) === 'node_modules' &&
        realpathSync(binary).startsWith(modules + '/'),
      'Expected a self-contained Pi install',
    );
  const profile = [
    realSandbox(root, serverPort ? [port, serverPort] : [port]),
    '(deny process-fork)(deny process-exec)(allow process-exec (literal ' +
      JSON.stringify(program) +
      '))',
    pi
      ? '(deny file-read-data (subpath "/Users"))'
      : '(deny file-read* (subpath "/Users"))',
    '(deny file-read* (subpath "/Library/Keychains") (subpath "/private/var/root"))',
    '(deny network-inbound)',
    serverPort
      ? '(allow network-inbound (local ip "localhost:' + serverPort + '"))'
      : '',
    pi
      ? '(allow file-read-data (literal ' +
        JSON.stringify(program) +
        ') (subpath ' +
        JSON.stringify(modules) +
        '))'
      : '',
  ].join('');
  function start(params: string[], timeout: number) {
    signal.throwIfAborted();
    const child = spawn(
      sandbox,
      ['-p', profile, program, ...(pi ? [binary] : []), ...params],
      {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout,
        killSignal: 'SIGKILL',
        signal,
      },
    );
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      if (stdout.length < 1024 * 1024) stdout += part;
    });
    const ended = new Promise<{ code: number | null; stdout: string }>(
      (resolve) => {
        let failed = false;
        child.on('error', () => {
          failed = true;
        });
        child.once('close', (code) =>
          resolve({ code: failed ? null : code, stdout }),
        );
      },
    );
    return { child, ended, output: () => stdout };
  }
  const version = await start(['--version'], 10_000).ended;
  assert.equal(version.code, 0, 'Sandbox or executable unavailable');
  assert.equal(version.stdout.match(/\d+\.\d+\.\d+/)?.[0], agentVersion(agent));
  const execute = () => start(args(input, serverPort), 30_000).ended;
  if (!serverPort) return await execute();
  const service = start(
    ['serve', '--hostname', '127.0.0.1', '--port', String(serverPort)],
    45_000,
  );
  try {
    const address = '127.0.0.1:' + serverPort;
    const end = Date.now() + 10_000;
    while (!service.output().includes(address)) {
      assert.ok(
        Date.now() < end &&
          service.child.exitCode === null &&
          service.child.signalCode === null,
        'OpenCode did not bind its local port',
      );
      await delay(100, undefined, { signal });
    }
    return await execute();
  } finally {
    if (service.child.exitCode === null && service.child.signalCode === null)
      service.child.kill('SIGKILL');
    await service.ended;
  }
}
