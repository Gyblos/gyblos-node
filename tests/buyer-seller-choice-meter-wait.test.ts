import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import type { BuyerStartupOptions } from '@gyblos/buyer/session-requirements';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SELLER_BADGES } from '@gyblos/core/constants';
import { createControlQuote } from '@gyblos/core/control-quotes';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchDeferred } from './support/batch-deferred';
import { controlFixture } from './support/control-fixture';

interface Probe {
  select(excluded: ReadonlySet<string>): Promise<unknown>;
  paid(name: string, sending?: () => void): Promise<unknown>;
}

function mockSelectionOnly() {
  const ports = import.meta.resolve('@gyblos/buyer/session-startup-ports');
  const target = ports.replace(
    'session-startup-ports.ts',
    'session-startup.ts',
  );
  const source = `export * from ${JSON.stringify(ports)};
    const probe=()=>globalThis.sellerChoiceMeterProbe;
    export function sessionSelection(){return (excluded)=>probe().select(excluded)}
    export function sessionPorts(args){return {
      select:args.select,
      free:async()=>{throw new Error('priced quotes only')},
      paid:(winner,signal,sending)=>probe().paid(String(args.input.messages[0].content),sending),
    }}`;
  registerHooks({
    resolve(name, context, next) {
      const mocked =
        context.parentURL === target && name === './session-startup-ports'
          ? source
          : undefined;
      return mocked
        ? {
            url: 'data:text/javascript,' + encodeURIComponent(mocked),
            shortCircuit: true,
          }
        : next(name, context);
    },
  });
}

mockSelectionOnly();

async function choiceRuntime(
  t: TestContext,
  pool?: BuyerStartupOptions['pool'],
  required?: () => Promise<boolean>,
) {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-choice-meter-wait-'));
  process.env.GYBLOS_HOME = home;
  await mkdir(join(home, 'buyer'), { recursive: true, mode: 0o700 });
  let closeRuntime: (() => Promise<void>) | undefined;
  t.after(async () => {
    await closeRuntime?.();
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  const { quoteBuyerExecution } = await import('@gyblos/buyer/quote-startup');
  const source = await controlFixture();
  source.request.params.maxAtomic = '100';
  const quote = await createControlQuote(
    source.request,
    source.context,
    source.ownerSigner,
  );
  const nodeId = quote.offer.nodeId;
  let now = quote.offer.issuedAt;
  t.mock.method(Date, 'now', () => now);
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  const loads: string[] = [];
  let selections = 0;
  let preparations = 0;
  const meter: ChatTokenizer = {
    input: () => 1,
    chat: () => 1,
    output: () => 1,
    count: () => 1,
  };
  const probe: Probe = {
    select: async () => {
      selections++;
      return { nodeId, quote };
    },
    paid: async (name, sending) => {
      sending?.();
      return {
        text: name,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
  };
  Object.assign(globalThis, { sellerChoiceMeterProbe: probe });
  const runtime = await quoteBuyerExecution({
    explainRefusal: async (run) => {
      preparations++;
      return run();
    },
    meter: async (modelId) => {
      loads.push(modelId);
      started.resolve();
      await release.promise;
      return meter;
    },
    pool:
      pool ??
      (async () => {
        throw new Error('unexpected pool backend');
      }),
  })({
    sessionAccess: required && { welcome: { required } },
    prepared: {
      stats: {},
      config: {
        request: {
          ...source.request.params,
          lowestReasoning: null,
          minimumBadge: SELLER_BADGES.DECLARED_USAGE,
          retention: [source.catalog.dataPolicy.retention],
          priceCeilings: {
            inputAtomicPerMtok: '9000000',
            outputAtomicPerMtok: '9000000',
          },
        },
        sellers: [],
        session: {
          depositAtomic: '100',
          lifetimeMs: 600000,
          withdrawDelaySeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
        },
      },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: quote.offer.buyer,
      mint: quote.offer.mint,
      rpcUrl: 'http://127.0.0.1:1',
    },
    dependencies: {},
    endpoint: { id: () => ({ toString: () => quote.offer.buyerNodeId }) },
    relayOnly: false,
  } as unknown as Parameters<BuyerExecutionFactory>[0]);
  closeRuntime = () => runtime.close();
  const selection = source.request.params.selection;
  const sellerChoice: BuyerSellerChoice = {
    ...selection,
    owner: quote.offer.owner,
    nodeId,
    contextTokens: 2048,
    inputAtomicPerMtok: quote.offer.prices.inputAtomicPerMtok,
    outputAtomicPerMtok: quote.offer.prices.outputAtomicPerMtok,
    expiresAt: now + 1000,
  };
  const ask = (signal = AbortSignal.timeout(10_000)) =>
    runtime.execute(
      {
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'chosen' }],
        maxTokens: 10,
      },
      signal,
      undefined,
      { selection, maxTokens: 10, sellerChoice },
    );
  return {
    ask,
    runtime,
    started,
    release,
    loads,
    sellerChoice,
    selections: () => selections,
    preparations: () => preparations,
    advance: () => {
      now += 35000;
    },
  };
}

void test('a listing that expires during tokenizer preparation is requoted instead of refused', async (t) => {
  const rig = await choiceRuntime(t);
  const { runtime, sellerChoice } = rig;
  const pending = rig.ask();
  try {
    await rig.started.promise;
    await assert.rejects(
      async () => runtime.closeChannel!(sellerChoice.nodeId, t.signal),
      { code: SESSION_CODES.BUSY },
    );
    rig.advance();
    rig.release.resolve();
    const result = await pending;
    assert.equal(result.text, 'chosen');
    assert.equal(rig.selections(), 1);
    assert.deepEqual(rig.loads, [sellerChoice.modelId]);
  } finally {
    rig.release.resolve();
    await pending.catch(() => undefined);
  }
});

for (const slow of [false, true])
  void test(
    'a failed owner close stops selection with a ' +
      (slow ? 'delayed' : 'ready') +
      ' profile',
    { timeout: 10000 },
    async (t) => {
      const entered = batchDeferred<void>();
      const finish = batchDeferred<void>();
      const reading = batchDeferred<void>();
      const profile = batchDeferred<boolean>();
      const failure = new Error('synthetic close interrupted');
      const { runtime, ask, release, sellerChoice, selections } =
        await choiceRuntime(
          t,
          async () => {
            entered.resolve();
            await finish.promise;
            throw failure;
          },
          async () => {
            reading.resolve();
            return profile.promise;
          },
        );
      release.resolve();
      assert.ok(runtime.closeChannel);
      const closing = runtime.closeChannel(
        sellerChoice.nodeId,
        AbortSignal.timeout(8000),
      );
      const refused = assert.rejects(closing, failure);
      try {
        await entered.promise;
        if (!slow) profile.resolve(false);
        const pending = ask();
        await reading.promise;
        if (!slow) await new Promise<void>((resolve) => setImmediate(resolve));
        finish.resolve();
        if (slow) await refused;
        profile.resolve(false);
        await assert.rejects(
          pending,
          (error: unknown) =>
            error instanceof UnsentSellerChoiceError &&
            error.code === SESSION_CODES.UNVERIFIED &&
            error.nodeId === sellerChoice.nodeId,
        );
        assert.equal(selections(), 0);
      } finally {
        profile.resolve(false);
        finish.resolve();
        await refused;
      }
    },
  );

function delayedSettlement(refundedAtomic: string | null = '99') {
  const entered = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const unexpected = async () => assert.fail('unexpected pool operation');
  const pool: BuyerStartupOptions['pool'] = async () => ({
    list: async () => [],
    retiredLegacy: async () => {
      entered.resolve();
      await finish.promise;
      return {
        channelId: 'synthetic',
        settlement: { chargedAtomic: '1', refundedAtomic },
      };
    },
    allocate: unexpected,
    renew: unexpected,
    admitRenewal: unexpected,
    begin: unexpected,
    resolve: unexpected,
    withdrawLegacy: unexpected,
    backend: unexpected,
    budget: unexpected,
    dispose: async () => undefined,
  });
  return { entered, finish, pool };
}

void test(
  'only a live question waits for a confirmed close of the chosen seller',
  { timeout: 10000 },
  async (t) => {
    const { entered, finish, pool } = delayedSettlement();
    const rig = await choiceRuntime(t, pool);
    const { runtime, sellerChoice } = rig;
    rig.release.resolve();
    assert.ok(runtime.closeChannel);
    assert.ok(runtime.prepareChannel);
    const controller = new AbortController();
    const closing = runtime.closeChannel(sellerChoice.nodeId, t.signal);
    try {
      await entered.promise;
      runtime.prepareChannel(sellerChoice);
      const pending = rig.ask();
      const cancelled = rig.ask(controller.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      controller.abort();
      await assert.rejects(cancelled, controller.signal.reason);
      assert.equal(rig.preparations(), 0);
      assert.deepEqual(rig.loads, []);
      assert.equal(rig.selections(), 0);
      await assert.rejects(
        async () => runtime.closeChannel!(sellerChoice.nodeId, t.signal),
        { code: SESSION_CODES.BUSY },
      );
      rig.advance();
      finish.resolve();
      assert.equal((await pending).text, 'chosen');
      assert.equal(rig.selections(), 1);
      assert.equal((await closing).settlement?.refundedAtomic, '99');
      assert.equal(rig.preparations(), 0);
      runtime.prepareChannel(sellerChoice);
      assert.equal(rig.preparations(), 1);
    } finally {
      finish.resolve();
      await closing;
    }
  },
);

void test(
  'a close without refund evidence does not release a waiting choice',
  { timeout: 10000 },
  async (t) => {
    const { entered, finish, pool } = delayedSettlement(null);
    const { runtime, ask, release, selections, sellerChoice } =
      await choiceRuntime(t, pool);
    release.resolve();
    assert.ok(runtime.closeChannel);
    const closing = runtime.closeChannel(sellerChoice.nodeId, t.signal);
    try {
      await entered.promise;
      const pending = ask(t.signal);
      await new Promise<void>((resolve) => setImmediate(resolve));
      finish.resolve();
      await assert.rejects(pending, { code: SESSION_CODES.UNVERIFIED });
      assert.equal(selections(), 0);
    } finally {
      finish.resolve();
      await closing;
    }
  },
);

void test(
  'closing one seller does not delay a different choice',
  { timeout: 10000 },
  async (t) => {
    const { entered, finish, pool } = delayedSettlement();
    const { runtime, ask, release, selections } = await choiceRuntime(t, pool);
    release.resolve();
    assert.ok(runtime.closeChannel);
    const closing = runtime.closeChannel('f'.repeat(64), t.signal);
    try {
      await entered.promise;
      assert.equal((await ask(t.signal)).text, 'chosen');
      assert.equal(selections(), 1);
    } finally {
      finish.resolve();
      await closing;
    }
  },
);
