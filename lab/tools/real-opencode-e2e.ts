// Authorized-only real-network end-to-end check: spawns or reuses the real buyer, creates a delegated
// key through the operator API, writes OpenCode's configuration with the shared generator, runs the real
// OpenCode binary sandboxed to loopback and reports timings. Never prints secrets. Revokes the key it
// created and never touches payments beyond what the key's limit authorizes.
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HTTP_STATUS, PORTS } from '@gyblos/config';
import { AGENT_TOOLS, type AgentEndpoint } from '@gyblos/node/agent-setup';
import { writeAgentFile } from '@gyblos/node/agent-setup-host';
import { isMain } from '@gyblos/runtime';

import {
  provisionTestHome,
  readOperatorToken,
  TEST_HOME,
} from './real-e2e-home';

const ORIGIN = `http://127.0.0.1:${PORTS.buyerProxy}`;
const MARKER = 'GYBLOS_REAL_E2E_OK';
const TIMEOUT_MS = 240_000;
const HTTP_TIMEOUT_MS = 30_000;
const MODELS_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 2_000;
const PROBE_INTERVAL_MS = 500;
const REUSE_PROBE_MS = 1_500;
const BUYER_STARTUP_MS = 60_000;
const BUYER_STOP_MS = 5_000;
const TAIL_LINES = 3;
const TAIL_CHARS = 300;
const LOOPBACK_SANDBOX = [
  '-p',
  '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))',
];

function usage(): never {
  console.error(
    'Usage: pnpm lab:real-opencode -- [--limit <atomic>] [--spawn] [--model <id>]\n' +
      'Runs the real OpenCode E2E against the buyer at ' +
      ORIGIN +
      '. With GYBLOS_HOME set, uses that real buyer home. Without it, provisions and reuses the dedicated devnet test home at ~/.gyblos-opencode-e2e from the committed test wallet fixture. Uses OPENCODE_BIN or ~/.opencode/bin/opencode.',
  );
  process.exit(1);
}

function args(argv: readonly string[]) {
  const out = {
    limit: '10000',
    spawn: false,
    model: undefined as string | undefined,
  };
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at] === '--limit') out.limit = argv[++at] ?? usage();
    else if (argv[at] === '--spawn') out.spawn = true;
    else if (argv[at] === '--model') out.model = argv[++at] ?? usage();
    else usage();
  }
  if (!/^[0-9]+$/.test(out.limit)) usage();
  return out;
}

interface KeyCreated {
  id: string;
  secret: string;
}

async function request(path: string, init: RequestInit, token: string) {
  const response = await fetch(new URL(path, ORIGIN), {
    ...init,
    headers: { ...(init.headers as object), authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  return response;
}

async function policyId(token: string): Promise<string> {
  const response = await request('/v1/gyblos/status', {}, token);
  if (!response.ok)
    throw new Error('status unavailable: HTTP ' + response.status);
  const body: unknown = await response.json();
  if (
    !body ||
    typeof body !== 'object' ||
    !('policyId' in body) ||
    typeof body.policyId !== 'string'
  )
    throw new Error('status without policyId');
  return body.policyId;
}

async function createKey(token: string, limit: string): Promise<KeyCreated> {
  const id = await policyId(token);
  const response = await request(
    '/v1/gyblos/api-keys',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'if-match': `"${id}"` },
      body: JSON.stringify({
        action: 'create',
        name: 'real-opencode-e2e',
        limitAtomic: limit,
      }),
    },
    token,
  );
  if (!response.ok)
    throw new Error('key creation refused: HTTP ' + response.status);
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('created' in body))
    throw new Error('no created key');
  const created = body.created;
  if (
    !created ||
    typeof created !== 'object' ||
    !('secret' in created) ||
    !('id' in created)
  )
    throw new Error('created key malformed');
  return { id: String(created.id), secret: String(created.secret) };
}

async function revokeKey(token: string, key: KeyCreated) {
  const id = await policyId(token);
  await request(
    '/v1/gyblos/api-keys',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'if-match': `"${id}"` },
      body: JSON.stringify({ action: 'revoke', id: key.id }),
    },
    token,
  ).catch(() => undefined);
}

async function keySpend(token: string, id: string) {
  const response = await request('/v1/gyblos/api-keys', {}, token);
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('snapshot' in body))
    return undefined;
  const snapshot = body.snapshot;
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    !('keys' in snapshot) ||
    !Array.isArray(snapshot.keys)
  )
    return undefined;
  for (const entry of snapshot.keys) {
    if (entry && typeof entry === 'object' && 'id' in entry && entry.id === id)
      return {
        spent: String((entry as { spentAtomic?: unknown }).spentAtomic),
        revoked: Boolean((entry as { revoked?: unknown }).revoked),
      };
  }
  return undefined;
}

async function endpoint(key: string): Promise<AgentEndpoint> {
  const response = await fetch(new URL('/v1/models', ORIGIN), {
    headers: { authorization: 'Bearer ' + key },
    signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new Error('models unavailable: HTTP ' + response.status);
  const body: unknown = await response.json();
  if (
    !body ||
    typeof body !== 'object' ||
    !('data' in body) ||
    !Array.isArray(body.data) ||
    !body.data.length
  )
    throw new Error('model list empty or malformed');
  const models = body.data.map((entry: unknown) => {
    if (!entry || typeof entry !== 'object')
      throw new Error('model entry malformed');
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== 'string' || typeof row.max_output_tokens !== 'number')
      throw new Error('model entry malformed');
    return {
      id: row.id,
      maxOutputTokens: row.max_output_tokens,
      ...(typeof row.context_length === 'number'
        ? { contextTokens: row.context_length }
        : {}),
    };
  });
  return { origin: ORIGIN, models, tokenEnv: 'GYBLOS_API_KEY' };
}

async function waitReady(deadline: number) {
  while (Date.now() < deadline) {
    const ok = await fetch(new URL('/v1/models', ORIGIN), {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    })
      .then(
        (response) =>
          response.status === HTTP_STATUS.unauthorized || response.ok,
      )
      .catch(() => false);
    if (ok) return;
    await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS));
  }
  throw new Error('buyer did not open its port in time');
}

async function spawnBuyer(): Promise<ChildProcess | undefined> {
  const taken = await fetch(new URL('/v1/models', ORIGIN), {
    signal: AbortSignal.timeout(REUSE_PROBE_MS),
  })
    .then(() => true)
    .catch(() => false);
  if (taken) {
    console.log('buyer already listening; reusing it (will not stop it)');
    return undefined;
  }
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'start'],
    { stdio: ['ignore', 'ignore', 'inherit'], env: process.env },
  );
  try {
    await waitReady(Date.now() + BUYER_STARTUP_MS);
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  console.log('buyer spawned for this run');
  return child;
}

async function runOpenCode(home: string, binary: string, model: string) {
  const environment = {
    HOME: home,
    PATH: '/usr/bin:/bin',
    TMPDIR: home,
    GYBLOS_API_KEY: process.env.GYBLOS_REAL_E2E_KEY ?? '',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_SHARE: 'true',
  };
  const started = performance.now();
  const child = spawn(
    '/usr/bin/sandbox-exec',
    [
      ...LOOPBACK_SANDBOX,
      binary,
      'run',
      '--standalone',
      '--model',
      'gyblos/' + model,
      `Reply with exactly ${MARKER} and nothing else.`,
    ],
    { cwd: home, env: environment, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
  const timer = setTimeout(() => child.kill('SIGKILL'), TIMEOUT_MS);
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  return {
    code,
    ms: Math.round(performance.now() - started),
    matched: out.includes(MARKER),
    stderrTail: err
      .trim()
      .split('\n')
      .slice(-TAIL_LINES)
      .join(' | ')
      .slice(0, TAIL_CHARS),
    stdoutTail: out
      .trim()
      .split('\n')
      .slice(-TAIL_LINES)
      .join(' | ')
      .slice(0, TAIL_CHARS),
  };
}

export async function main(argv: readonly string[] = process.argv.slice(2)) {
  const options = args(argv);
  const binary =
    process.env.OPENCODE_BIN ??
    join(process.env.HOME ?? '', '.opencode/bin/opencode');
  let homeEnv = process.env.GYBLOS_HOME;
  if (!homeEnv) {
    homeEnv = TEST_HOME;
    process.env.GYBLOS_HOME = homeEnv;
    await provisionTestHome(homeEnv);
  }
  const buyer = await spawnBuyer();
  const token = await readOperatorToken(homeEnv);
  const work = await mkdtemp(join(tmpdir(), 'gyblos-real-e2e-'));
  let created: KeyCreated | undefined;
  try {
    created = await createKey(token, options.limit);
    console.log('delegated key created (limit ' + options.limit + ' atomic)');
    process.env.GYBLOS_REAL_E2E_KEY = created.secret;
    const ep = await endpoint(created.secret);
    const model = options.model ?? ep.models[0]!.id;
    if (!ep.models.some((entry) => entry.id === model))
      throw new Error('model not served: ' + model);
    const written = await writeAgentFile(AGENT_TOOLS.OPENCODE, ep, work, {});
    console.log(
      'opencode configuration written by the shared generator at ' +
        written.path,
    );
    const result = await runOpenCode(work, binary, model);
    const spend = await keySpend(token, created.id);
    console.log(
      JSON.stringify({
        opencode: { exit: result.code, matched: result.matched, ms: result.ms },
        spend,
        stderrTail: result.stderrTail,
        stdoutTail: result.stdoutTail,
      }),
    );
    if (result.code !== 0 || !result.matched) {
      console.error('E2E FAILED');
      process.exitCode = 1;
    } else
      console.log('E2E PASSED: real OpenCode answered through the real buyer');
  } finally {
    if (created) await revokeKey(token, created);
    await rm(work, { recursive: true, force: true });
    delete process.env.GYBLOS_REAL_E2E_KEY;
    if (buyer) {
      buyer.kill('SIGTERM');
      await Promise.race([
        once(buyer, 'close'),
        new Promise((resolve) => setTimeout(resolve, BUYER_STOP_MS)),
      ]);
    }
  }
}

if (isMain(import.meta.url))
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'real-opencode-e2e failed',
    );
    process.exitCode = 1;
  });
