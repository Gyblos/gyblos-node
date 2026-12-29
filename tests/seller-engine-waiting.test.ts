import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SELLER_READINESS } from '@gyblos/config';
import { engineWaitingLine, startupFailure } from '@gyblos/node-app/daemon';
import { NODE_ERROR_CODES, SELLER_DAEMON_STATES } from '@gyblos/node/constants';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { prepareSellerOffers } from '@gyblos/node/seller-offers';
import { sellerSettings } from '@gyblos/node/seller-settings';
import {
  ENGINE_ERROR_CODES,
  P2P_ROLES,
  type EngineErrorCode,
} from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import type { MemorySnapshot } from '@gyblos/runtime/memory';

import { NATIVE_CAPABILITY } from './support/native-runtime';
import {
  daemonReady,
  daemonStatus,
  status,
  system,
  withHome,
} from './support/status-fixture';

const SNAPSHOT: MemorySnapshot = {
  source: 'linux-memavailable',
  vmAvailableBytes: 8 * 1024 ** 3,
  cgroup: null,
};
const offer = (name: string) =>
  `[[offers]]\nmodel = "${name}"\ncustom = true\nreasoning = ["off"]\n` +
  'engine = { kind = "openai", url = "http://127.0.0.1:1/v1", context_tokens = 4096 }\n' +
  'free = { daily_token_cap = 200000, per_buyer_cap = 5000 }\n';
const config = (...names: string[]) =>
  'version = 1\n\n[node]\nnetwork = "devnet"\n\n' + names.map(offer).join('');

function settings(...names: string[]) {
  const parsed = parseNodeConfig(config(...names));
  assert.ok(parsed.ok, JSON.stringify(parsed));
  return sellerSettings(parsed.config, {});
}

type Answer = EngineErrorCode | 'ok';
function engines(answers: Readonly<Record<string, readonly Answer[]>>) {
  const asked = new Map<string, number>();
  const create: typeof createSellerEngine = (entry, dependencies) => {
    const prepared = createSellerEngine(entry, dependencies);
    return {
      ...prepared,
      engine: {
        ...prepared.engine,
        capabilities: () => prepared.engine.capabilities(),
        describe: async () => {
          const name = entry.model.id;
          const turn = asked.get(name) ?? 0;
          asked.set(name, turn + 1);
          const script = answers[name]!;
          const answer = script[Math.min(turn, script.length - 1)]!;
          if (answer !== 'ok') throw new EngineError(answer);
          return { name, contextTokens: 4096 };
        },
        generate: async () => ({
          text: 'ok',
          usage: {
            inputTokens: 1,
            outputTokens: 1,
            totalDurationNs: 0,
            loadDurationNs: 0,
            inputDurationNs: 0,
            outputDurationNs: 0,
          },
          finishReason: 'stop',
        }),
      },
    };
  };
  return { create, asked };
}

function waitingRun(
  answers: Readonly<Record<string, readonly Answer[]>>,
  snapshot: () => Promise<MemorySnapshot> = async () => SNAPSHOT,
) {
  const { create, asked } = engines(answers);
  const codes: unknown[] = [];
  const delays: number[] = [];
  const start = () =>
    prepareSellerOffers(settings(...Object.keys(answers)), {
      fetch: globalThis.fetch,
      environment: {},
      snapshot,
      record: async () => undefined,
      create,
      waiting: async (code) => {
        codes.push(code);
      },
      delay: async (ms) => {
        delays.push(ms);
      },
    });
  return { start, asked, codes, delays };
}

void test('a seller keeps waiting for an engine that is still loading, with a bounded backoff', async () => {
  const run = waitingRun({
    'acme-a': [
      ...Array<Answer>(7).fill(ENGINE_ERROR_CODES.UNAVAILABLE),
      ENGINE_ERROR_CODES.TIMEOUT,
      'ok',
    ],
  });
  const { ready, pending } = await run.start();
  assert.equal(ready.length, 1);
  assert.equal(pending.length, 0);
  assert.deepEqual(run.codes, [
    ...Array<string>(7).fill(ENGINE_ERROR_CODES.UNAVAILABLE),
    ENGINE_ERROR_CODES.TIMEOUT,
  ]);
  assert.equal(run.delays[0], SELLER_READINESS.firstRetryMs);
  for (const [index, delay] of run.delays.entries())
    assert.ok(
      delay <= SELLER_READINESS.retryMs &&
        delay >= (run.delays[index - 1] ?? 0),
    );
  assert.equal(run.delays.at(-1), SELLER_READINESS.retryMs);
});

void test('a seller keeps waiting when an engine rejects its first check', async () => {
  const run = waitingRun({ 'acme-a': [ENGINE_ERROR_CODES.REJECTED, 'ok'] });
  const { ready, pending } = await run.start();
  assert.equal(ready.length, 1);
  assert.equal(pending.length, 0);
  assert.deepEqual(run.codes, [ENGINE_ERROR_CODES.REJECTED]);
});

void test('a seller waits for memory that a loading engine is using', async () => {
  let reads = 0;
  const run = waitingRun({ 'acme-a': ['ok'] }, async () =>
    ++reads === 1 ? { ...SNAPSHOT, vmAvailableBytes: 1 } : SNAPSHOT,
  );
  assert.equal((await run.start()).ready.length, 1);
  assert.deepEqual(run.codes, [NODE_ERROR_CODES.SELLER_MEMORY_HEADROOM]);
});

void test('a refusal that waiting cannot fix stops the start with its own code', async () => {
  for (const code of [
    ENGINE_ERROR_CODES.AUTH,
    ENGINE_ERROR_CODES.INVALID_RESPONSE,
  ]) {
    const run = waitingRun({ 'acme-a': [code] });
    await assert.rejects(run.start(), { code });
    assert.deepEqual(run.codes, []);
  }
});

void test('with several offers one that may still load keeps the seller waiting and shows the one to fix', async () => {
  const run = waitingRun({
    'acme-a': [ENGINE_ERROR_CODES.UNAVAILABLE, 'ok'],
    'acme-b': [ENGINE_ERROR_CODES.AUTH],
  });
  const { ready, pending } = await run.start();
  assert.equal(ready[0]!.settings.offer.modelId, 'acme-a');
  assert.equal(pending[0]!.settings.offer.modelId, 'acme-b');
  assert.deepEqual(run.codes, [ENGINE_ERROR_CODES.AUTH]);
});

void test('seller status: a seller waiting for its engine is WAITING with the code, a hint and what to check', () =>
  withHome(async (home) => {
    const waiting = {
      status: 'waiting',
      phase: 'private-engine-warmup',
      code: ENGINE_ERROR_CODES.UNAVAILABLE,
    };
    await daemonStatus(home, waiting);
    const container = { GYBLOS_CONTAINER: '1' };
    const active = system(home, { daemonInContainer: async () => true });
    const shown = await status(home, active, [], container);
    assert.equal(shown.code, 1);
    assert.match(shown.stdout, /^Result: WAITING$/m);
    assert.match(
      shown.stdout,
      /^ {2}Waiting for the engine: ENGINE_UNAVAILABLE \(.+\)$/m,
    );
    assert.match(
      shown.stdout,
      /url and model .*gyblos doctor.*then restart the seller/,
    );
    const inactive = system(home, { daemonInContainer: async () => false });
    const stopped = await status(home, inactive, [], container);
    assert.match(stopped.stdout, /^Result: STOPPED$/m);
    assert.doesNotMatch(stopped.stdout, /last start failed|Waiting for/);
    for (const other of [
      system(home),
      system(home, { platform: 'win32', uid: undefined }),
    ]) {
      const unknown = await status(home, other);
      assert.match(unknown.stdout, /^Result: NOT_CONFIRMED$/m);
      assert.match(
        unknown.stdout,
        /^ {2}It was waiting for the engine: ENGINE_UNAVAILABLE \(.+\)$/m,
      );
      assert.match(unknown.stdout, /Without a service, status\.json shows/);
      assert.doesNotMatch(unknown.stdout, /keeps trying/);
    }
    await daemonReady(home);
    const ready = await status(home, active, [], container);
    assert.match(ready.stdout, /^Result: RUNNING$/m);
  }));

void test('the daemon prints one line for an engine failure and for an engine it waits for', () => {
  assert.match(
    startupFailure(new EngineError(ENGINE_ERROR_CODES.INVALID_RESPONSE)) ?? '',
    /^gyblos seller: startup failed: ENGINE_INVALID_RESPONSE \(.*thinking.*\)\n$/,
  );
  assert.match(
    engineWaitingLine(ENGINE_ERROR_CODES.UNAVAILABLE),
    /^gyblos seller: waiting for the engine: ENGINE_UNAVAILABLE \(.+\)\n$/,
  );
});

function statusEngine(...answers: Answer[]): typeof createSellerEngine {
  const { create } = engines({ 'acme-a': answers });
  return (entry, dependencies) => {
    const prepared = create(entry, dependencies);
    return {
      ...prepared,
      readiness: { ...prepared.readiness, localResources: false },
    };
  };
}

void test(
  'a seller start writes waiting with its code, then goes on once the engine answers',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async () => {
    const { createNode } = await import('@gyblos/node');
    const { setupRole } = await import('@gyblos/node/roles');
    const directory = await mkdtemp(join(tmpdir(), 'gyblos-waiting-'));
    const previous = {
      GYBLOS_HOME: process.env.GYBLOS_HOME,
      GYBLOS_CONFIG: process.env.GYBLOS_CONFIG,
    };
    try {
      process.env.GYBLOS_HOME = join(directory, 'home');
      process.env.GYBLOS_CONFIG = join(directory, 'config.toml');
      await writeFile(process.env.GYBLOS_CONFIG, config('acme-a'));
      await setupRole({
        role: P2P_ROLES.SELLER,
        mint: '2vXUXK2rJTPtb7Wx9em4W9FdgtfD6HTnFxZz5oirLVcH',
      });
      const path = join(
        process.env.GYBLOS_HOME,
        P2P_ROLES.SELLER,
        'status.json',
      );
      const read = async () =>
        JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
      let seen: Promise<Record<string, unknown>> | undefined;
      const node = createNode({
        createEngine: statusEngine(ENGINE_ERROR_CODES.UNAVAILABLE, 'ok'),
        engineRetryMs: 1,
        engineWaiting: (code) => {
          assert.equal(code, ENGINE_ERROR_CODES.UNAVAILABLE);
          assert.equal(seen, undefined);
          seen = read();
        },
        bind: async () => {
          throw new Error('synthetic bind');
        },
      });
      await assert.rejects(node.start(), /synthetic bind/);
      const waiting = await seen;
      assert.ok(waiting);
      assert.equal(waiting.status, SELLER_DAEMON_STATES.WAITING);
      assert.equal(waiting.phase, 'private-engine-warmup');
      assert.equal(waiting.code, ENGINE_ERROR_CODES.UNAVAILABLE);
      assert.equal((await read()).phase, 'iroh-endpoint');
      const refused = createNode({
        createEngine: statusEngine(ENGINE_ERROR_CODES.AUTH),
        engineWaiting: () => assert.fail('waited'),
      });
      await assert.rejects(refused.start(), { code: ENGINE_ERROR_CODES.AUTH });
      const failed = await read();
      assert.equal(failed.status, SELLER_DAEMON_STATES.FAILED);
      assert.equal(failed.code, ENGINE_ERROR_CODES.AUTH);
    } finally {
      for (const [name, value] of Object.entries(previous))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      await rm(directory, { recursive: true, force: true });
    }
  },
);
