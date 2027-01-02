import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_LIMITS, TRANSPORT_LIMITS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { ControlAdmission } from '@gyblos/core/control-admission';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import { ControlError } from '@gyblos/protocol/control-validation';
import type { Engine } from '@gyblos/protocol/engine';

import {
  failureCode,
  issueBurst,
  summarize,
  type Latency,
} from './channel-benchmark-stats';
import { traceLaunch } from './channel-burst-proof';
import { costs, validateCosts } from './channel-cost-samples';
import { benchmarkMessages, launch } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const profiling = costs.enabled;
const slots = 32;
const paired = [
  [1, 10],
  [2, 6],
  [8, 1],
  [16, 1],
  [slots, 1],
] as const;
const timeoutMs = 900000;
const length = 96;
const input = { messages: benchmarkMessages, maxTokens: length };
const schedule = [
  [1, 10],
  [2, 6],
  [8, 4],
  [16, 2],
  [slots, 2],
] as const;

interface Load {
  concurrency: number;
  immediate?: number;
  pairedRun?: boolean;
  blockTargetTokens?: number;
  early?: boolean;
}
async function benchmark(
  t: TestContext,
  engine: Engine,
  name: string,
  { concurrency, immediate, pairedRun, blockTargetTokens, early }: Load,
) {
  if (early) {
    const limits: { earlyBlockMaxInFlight: number } = BATCH_SESSION_DEFAULTS;
    t.mock.property(limits, 'earlyBlockMaxInFlight', concurrency);
  }
  if (profiling)
    t.after(() => {
      costs.report();
    });
  const window = Math.max(slots, immediate ?? 0);
  const requestsPerMinute = Math.max(
    TRANSPORT_LIMITS.paidRequestsPerWindow,
    window + 1,
  );
  const {
    buyer,
    meter,
    f,
    offers,
    refresh,
    quote,
    failures: records,
  } = await qwenChannel(t, engine, window, {
    timeoutMs,
    blockTargetTokens,
    requestsPerMinute,
    observeFailures: immediate === 500,
  });
  const inputTokens = meter.chat(input.messages);
  const initial = f.buyer.snapshot();
  assert.ok(initial.channelId);
  let requests = 0;
  let paid = 0;
  let active = 0;
  let peak = 0;
  let origin = 0;
  const waits: number[] = [];
  const starts: number[] = [];
  const produced: number[] = [];
  offers.generate(async (args) => {
    assert.equal(args.inputTokens, inputTokens);
    assert.equal(args.maxTokens, length);
    assert.equal(args.reasoning, REASONING_LEVELS.OFF);
    assert.ok(JSON.stringify(args.messages) === JSON.stringify(input.messages));
    starts.push(performance.now() - origin);
    peak = Math.max(peak, ++active);
    let seen = false;
    try {
      return await engine.generate({
        ...args,
        onText: async (text) => {
          if (text && !seen) {
            produced.push(performance.now() - origin);
            seen = true;
          }
          await args.onText?.(text);
        },
      });
    } finally {
      active--;
    }
  });
  const charge = (length + inputTokens) * 8;
  const assertSettled = () => {
    assert.equal(offers.generations(), requests);
    for (const side of [f.buyer, f.seller()]) {
      const snapshot = side.snapshot();
      assert.equal(snapshot.channelId, initial.channelId);
      assert.equal(snapshot.cumulativeAtomic, String(paid));
      assert.equal(snapshot.reservedAtomic, '0');
    }
  };

  const admission =
    immediate || pairedRun
      ? t.mock.method(ControlAdmission.prototype, 'openConnection')
      : undefined;
  let baseline: ReturnType<typeof summarize> | undefined;
  async function burst(width: number, peer: boolean, profile = false) {
    refresh();
    const indexes = Array.from({ length: width }, (_, i) => i);
    const quotes = peer
      ? await Promise.all(indexes.map(() => quote(++requests, length)))
      : [];
    const before = produced.length;
    const beforeStart = starts.length;
    const offset = admission?.mock.callCount() ?? 0;
    const trace = peer && width > slots ? traceLaunch(f, quotes) : undefined;
    origin = performance.now();
    const execute = async (i: number) => {
      const dispatched = performance.now() - origin;
      let first = 0;
      let fragment = '';
      let streamed = '';
      const receive = async (text: string) => {
        if (text && !first) {
          first = performance.now() - origin;
          fragment = text;
        }
        streamed += text;
      };
      const reply = peer
        ? await buyer.execute(quotes[i]!, input, t.signal, receive)
        : await engine.generate({
            ...input,
            reasoning: REASONING_LEVELS.OFF,
            inputTokens,
            signal: t.signal,
            onText: receive,
          });
      const end = performance.now() - origin;
      assert.ok(streamed.length && streamed === reply.text);
      return { first, end, streamed, fragment, dispatched };
    };
    const limit =
      peer && !immediate && !pairedRun ? Math.min(width, concurrency) : width;
    const run = () => issueBurst(width, limit, execute);
    let results: Awaited<ReturnType<typeof run>>;
    try {
      results = profile && peer ? await costs.burst(run) : await run();
    } finally {
      trace?.restore();
    }
    const elapsedMs = Math.round(performance.now() - origin);
    const proof = trace?.report(
      results,
      paid,
      f.buyer.snapshot(),
      f.seller().snapshot(),
      quotes.map(() => charge),
    );
    if (trace)
      t.diagnostic(
        JSON.stringify({ name, width, stages: trace.stages(), proof }),
      );
    const failures = results.filter((r) => r.status === 'rejected');
    if (failures.length) {
      const counts = new Map<string, number>();
      const phases = new Map<string, number>();
      for (const [i, quote] of quotes.entries()) {
        if (results[i]?.status !== 'rejected') continue;
        const phase =
          records.get(quote.offer.requestId)?.[0]?.phase ?? 'unobserved';
        phases.set(phase, (phases.get(phase) ?? 0) + 1);
      }
      let unclassified = 0;
      for (const failure of failures) {
        const code = failureCode(failure.reason, peer);
        if (!code) {
          unclassified++;
          continue;
        }
        counts.set(code, (counts.get(code) ?? 0) + 1);
      }
      t.diagnostic(
        JSON.stringify({
          name,
          width,
          peer,
          limit,
          blockTargetTokens,
          failed: failures.length,
          codes: Object.fromEntries(counts),
          phases: Object.fromEntries(phases),
          unclassified,
          elapsedMs,
          completed: results.length - failures.length,
          reachedEngine: peer ? starts.length - beforeStart : undefined,
          startedText: peer ? produced.length - before : undefined,
          admissionLimits: admission?.mock.calls
            .slice(offset)
            .filter(
              ({ error }) =>
                error instanceof ControlError &&
                error.code === CONTROL_CODES.LIMIT,
            ).length,
          buyerApproved: f.buyer.snapshot().cumulativeAtomic,
          sellerApproved: f.seller().snapshot().cumulativeAtomic,
          peak,
          started: results.length,
          buyerReserved: f.buyer.snapshot().reservedAtomic,
          sellerReserved: f.seller().snapshot().reservedAtomic,
          direct: baseline,
        }),
      );
      assert.fail('Incomplete burst, excluding partial timing samples');
    }
    if (proof) {
      assert.ok(proof.matches, 'Unaccounted channel balance');
      for (const row of proof.groups) {
        assert.ok(row.buyerHold && row.sellerHold && row.terminal);
        assert.equal(row.signed, charge);
        assert.equal(row.accepted, charge);
        assert.equal(row.acknowledged, charge);
      }
    }
    const rows: Latency[] = [];
    const firstCounts: number[] = [];
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      const { first, end, streamed, fragment, dispatched } = result.value;
      if (peer) waits.push(dispatched);
      const tokens = meter.count(streamed);
      assert.equal(tokens, length);
      rows.push({ first, end, tokens });
      firstCounts.push(meter.count(fragment));
    }
    if (peer) {
      paid += width * charge;
      assert.equal(produced.length - before, width);
    }
    assertSettled();
    return { rows, firstCounts };
  }
  await burst(1, false);
  await burst(1, true);
  const cases: ReadonlyArray<readonly [number, number]> = pairedRun
    ? paired
    : immediate
      ? [[immediate, 1]]
      : schedule;
  for (const [width, rounds] of cases) {
    waits.length = 0;
    baseline = undefined;
    starts.length = 0;
    produced.length = 0;
    peak = 0;
    const direct: Latency[][] = [];
    const p2p: Latency[][] = [];
    const chunks: number[] = [];
    for (let round = 0; round < rounds; round++) {
      for (const peer of round % 2 ? [true, false] : [false, true]) {
        if ((immediate || (pairedRun && width > 2)) && peer) {
          await delay(2200, undefined, { signal: t.signal });
          baseline = summarize(direct, width, length);
          if (width > slots)
            process.stdout.write(
              JSON.stringify({ name, width, baseline }) + '\n',
            );
        }
        const result = await burst(width, peer, profiling);
        if (peer) chunks.push(...result.firstCounts);
        (peer ? p2p : direct).push(result.rows);
      }
    }
    const median = (values: number[]) =>
      Math.round(
        values.sort((a, b) => a - b)[Math.ceil(values.length / 2) - 1]!,
      );
    const cost = profiling ? costs.report() : undefined;
    if (cost) validateCosts(cost, width * rounds);
    const report = {
      cost,
      name,
      width,
      rounds,
      concurrency: pairedRun ? width : concurrency,
      blockTargetTokens,
      requestsPerMinute,
      inputTokens,
      length,
      peak,
      direct: summarize(direct, width, length),
      p2p: summarize(p2p, width, length),
      queueMs: median(waits),
      sellerStartMs: median(starts),
      sellerTextMs: median(produced),
      firstChunkTokens: median(chunks),
    };
    if (early)
      assert.equal(
        report.firstChunkTokens,
        BATCH_SESSION_DEFAULTS.firstWindowBlockTargetTokens + 1,
      );
    process.stdout.write(JSON.stringify(report) + '\n');
  }
  await buyer.disconnect();
  await buyer.settled();
  const closed = await f.seller().close();
  assert.equal(closed.chargedAtomic, String(paid));
  assert.ok(closed.refundedAtomic !== null);
  assert.equal(BigInt(closed.refundedAtomic) + BigInt(paid), 1000000n);
  assert.equal(
    (await f.buyer.reconcile(f.observe))?.chargedAtomic,
    String(paid),
  );
  t.diagnostic(
    JSON.stringify({ name, requests, paid, refund: closed.refundedAtomic }),
  );
}

for (const ollama of [true, false]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  const loads: Load[] = [
    { concurrency: 500, immediate: 500, early: true },
    { concurrency: BUYER_LIMITS.maxConcurrent },
    { concurrency: CONTROL_CAPACITY.connectionsPerPeer },
    {
      concurrency: slots,
      pairedRun: true,
      blockTargetTokens: BATCH_SESSION_DEFAULTS.blockTargetTokens,
    },
    { concurrency: slots, pairedRun: true },
    {
      concurrency: 500,
      immediate: 500,
      blockTargetTokens: BATCH_SESSION_DEFAULTS.blockTargetTokens,
    },
    ...[8, 16, slots, 128, 500].map((width) => ({
      concurrency: width,
      immediate: width,
    })),
  ];
  for (const load of loads) {
    const mode = load.early
      ? 'historical 500'
      : load.pairedRun
        ? load.blockTargetTokens
          ? 'paired control'
          : 'paired first'
        : load.blockTargetTokens
          ? 'uniform ' + String(load.concurrency)
          : (load.immediate ? 'immediate ' : 'queued ') +
            String(load.concurrency);
    void test(
      'C03 ' + mode + ' direct and Iroh streaming on local Solana with ' + name,
      { timeout: timeoutMs },
      async (t) => {
        const engine = await launch(t, ollama, { slots, timeoutMs });
        await benchmark(t, engine, name, load);
      },
    );
  }
}
