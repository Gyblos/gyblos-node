import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import { runBuyerSidecar } from '@gyblos/buyer/desktop-service';
import { FreeBuyerStartupError } from '@gyblos/buyer/free-startup';
import { recordStartRefusal } from '@gyblos/buyer/start-refusal';
import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { ManagedBuyer } from '@gyblos/desktop/x402-managed';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { BuyerInitError } from '@gyblos/node/buyer-init';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { readDiagnostics } from '@gyblos/runtime/diagnostics';

import { cliE2eUntil } from './support/cli-e2e-wait';
import { devnetClient } from './support/desktop-network';

const WAITS = [10, 20, 40];
const URL_ = 'http://127.0.0.1:8090/v1/chat/completions';
const POLICY = {
  version: BUYER_API.VERSION,
  policyId: '00000000-0000-4000-8000-000000000001',
  model: 'qwen3-0.6b',
  maxTokens: 128,
  maxAtomic: '0',
  network: DEVNET,
  mint: DEVNET_USDC,
  payer: '11111111111111111111111111111111',
};

class Worker extends EventEmitter {
  private readonly port = new EventEmitter();
  constructor(
    start: () => Promise<{ close(): Promise<void> }>,
    refused?: (error: unknown) => Promise<void>,
    leavesAfter = 0,
  ) {
    super();
    setImmediate(() => {
      this.emit('spawn');
      void runBuyerSidecar(
        {
          on: (event, listener) => this.port.on(event, listener),
          postMessage: (message) => this.emit('message', message),
        },
        async () => ({ url: URL_, ...(await start()) }),
        async () => 'synthetic-private-token',
        (code) => setTimeout(() => this.emit('exit', code), leavesAfter),
        undefined,
        refused,
      );
    });
  }
  postMessage(data: unknown) {
    this.port.emit('message', { data });
  }
  kill() {}
}

async function desktop(
  t: TestContext,
  start: (
    attempt: number,
    environment: HomeEnvironment,
  ) => Promise<{ close(): Promise<void> }>,
  waits: readonly number[] = WAITS,
  leavesAfter = 0,
) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyb-start-retry-')),
  );
  const environment = { GYBLOS_HOME: directory };
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const client = devnetClient(budget, async () => Response.json(POLICY));
  const workers: Worker[] = [];
  const managed = new ManagedBuyer(
    () => {
      const attempt = workers.length + 1;
      const worker = new Worker(
        () => start(attempt, environment),
        (error) => recordStartRefusal(environment, error),
        leavesAfter,
      );
      workers.push(worker);
      return worker;
    },
    () => client.disconnect(),
  );
  const buyer = automaticBuyer(
    {
      start: () => managed.start(directory),
      stop: () => managed.stop(),
      close: () => managed.close(),
    },
    client,
    budget,
    waits,
  );
  t.after(async () => {
    await buyer.close();
    await rm(directory, { recursive: true, force: true });
  });
  return {
    buyer,
    budget,
    client,
    environment,
    workers,
    codes: async () =>
      (
        await readDiagnostics(
          rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.diagnostics),
        )
      ).map(({ code }) => code),
  };
}
async function askedAgain(workers: readonly Worker[], starting: Promise<void>) {
  let ended = false;
  void starting.then(
    () => (ended = true),
    () => (ended = true),
  );
  return cliE2eUntil(
    async () => workers.length > 1 || (ended ? false : undefined),
    () => undefined,
    'a second start of the buyer',
  );
}
const refusedFor = (reason: FreeBuyerStartupError['reason']) => async () => {
  throw new FreeBuyerStartupError(reason);
};
const inUse = async () => {
  throw new NodeError(NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);
};

void test('the app gets its buyer when the one of a killed app leaves the home late', async (t) => {
  const app = await desktop(
    t,
    (_attempt, environment) =>
      withBuyerRuntime(environment, async () => ({ close: async () => {} })),
    Array.from({ length: 100 }, () => 200),
  );
  const holder = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      fileURLToPath(new URL('support/runtime-holder.ts', import.meta.url)),
    ],
    {
      env: { ...process.env, ...app.environment },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const left = once(holder, 'exit');
  t.after(() => holder.kill('SIGKILL'));
  await once(holder.stdout, 'data');
  const starting = app.buyer.start();
  const again = await askedAgain(app.workers, starting);
  holder.kill('SIGKILL');
  await left;
  assert.ok(again, 'nothing asked for the buyer again');
  await starting;
  assert.equal(app.client.policy()?.policyId, POLICY.policyId);
  const codes = await app.codes();
  assert.equal(codes.length, app.workers.length - 1);
  assert.deepEqual(
    [...new Set(codes)],
    [NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE],
  );
});

void test('a home that stays in use is asked for once per wait and no more', async (t) => {
  const app = await desktop(t, inUse);
  await assert.rejects(app.buyer.start());
  assert.equal(app.workers.length, WAITS.length + 1);
  await delay(100);
  assert.equal(app.workers.length, WAITS.length + 1);
  assert.equal((await app.codes()).length, WAITS.length + 1);
});

void test('a refused buyer that leaves after the wait does not end the asking', async (t) => {
  const app = await desktop(
    t,
    async (attempt) => (attempt === 1 ? inUse() : { close: async () => {} }),
    WAITS,
    200,
  );
  await app.buyer.start();
  assert.equal(app.workers.length, 2);
  assert.equal(app.client.policy()?.policyId, POLICY.policyId);
});

for (const reason of [
  FREE_BUYER_STARTUP.LOGIN_REQUIRED,
  FREE_BUYER_STARTUP.SESSION_REQUIRED,
  FREE_BUYER_STARTUP.DEPOSIT_MINIMUM,
  FREE_BUYER_STARTUP.SELECTION_INVALID,
  FREE_BUYER_STARTUP.PORT_IN_USE,
])
  void test(`a buyer refused with ${reason} is shown at once`, async (t) => {
    const app = await desktop(t, refusedFor(reason));
    await assert.rejects(app.buyer.start());
    assert.equal(app.workers.length, 1);
    assert.deepEqual(await app.codes(), [reason]);
  });

void test('a home that could not be prepared names its own code', async (t) => {
  const app = await desktop(t, async () => {
    throw new BuyerInitError(BUYER_INIT_CODES.UNAVAILABLE);
  });
  await assert.rejects(app.buyer.start());
  assert.deepEqual(await app.codes(), [BUYER_INIT_CODES.UNAVAILABLE]);
});

void test('closing the app ends a long wait for the home at once', async (t) => {
  const app = await desktop(t, inUse, [30_000]);
  const ended = assert.rejects(app.buyer.start());
  await cliE2eUntil(
    async () => (await app.codes()).length > 0 || undefined,
    () => undefined,
    'the first refusal',
  );
  await delay(50);
  const from = performance.now();
  await app.buyer.close();
  await ended;
  assert.ok(performance.now() - from < 5_000);
  assert.equal(app.workers.length, 1);
});

void test('spending that needs review stops asking for a home in use', async (t) => {
  const app = await desktop(t, async (attempt) => {
    if (attempt === 1) {
      await app.budget.authorize(POLICY, '0');
      await app.budget.reserve('unfinished');
    }
    return inUse();
  });
  await assert.rejects(app.buyer.start());
  assert.equal(app.workers.length, 1);
});

void test('a buyer that was ready and died does not start again by itself', async (t) => {
  const app = await desktop(t, async () => ({ close: async () => {} }));
  await app.buyer.start();
  app.workers[0]!.emit('exit', 1);
  assert.equal(app.client.policy(), null);
  await delay(100);
  assert.equal(app.workers.length, 1);
});
