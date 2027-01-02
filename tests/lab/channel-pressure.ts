import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_METHODS, batchRequestMs } from '@gyblos/protocol/batch-channel';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { Engine } from '@gyblos/protocol/engine';

import { failureCode, issueBurst } from './channel-benchmark-stats';
import { traceLaunch } from './channel-burst-proof';
import {
  arrivalSummary,
  lengths,
  percentiles,
  pressureProfile,
  terminalSummary,
} from './channel-pressure-profile';
import { launch, benchmarkMessages as messages } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const profile = pressureProfile(
  process.env.GYBLOS_LAB_PRESSURE_WIDTH,
  process.env.GYBLOS_LAB_PRESSURE_PACED,
);
const { width, count, intervalMs } = profile;
const timeoutMs = 900000;
type Channel = Awaited<ReturnType<typeof qwenChannel>>;

function stages(channel: Channel, engine: Engine) {
  const { f, offers, service } = channel;
  const context = new AsyncLocalStorage<string>();
  const expires = new Map<string, number>();
  const times = new Map<string, number>();
  const model: number[] = [];
  const callbacks: number[] = [];
  let longestCallback = 0;
  const terminal: number[] = [];
  let headroom = Infinity;
  let budget = Infinity;
  let peak = 0;
  let active = 0;
  let backlog = 0;
  const exchange = service.exchange.bind(service);
  service.exchange = (request, ...tail) => {
    if (request.method !== BATCH_METHODS.EXECUTE)
      return exchange(request, ...tail);
    expires.set(request.params.requestId, request.params.quote.offer.expiresAt);
    budget = Math.min(budget, batchRequestMs(request.params.input));
    return context.run(request.params.requestId, () =>
      exchange(request, ...tail),
    );
  };
  const seller = f.seller();
  const reserve = seller.reserveBlocks.bind(seller);
  seller.reserveBlocks = (...args) => {
    const deadline = expires.get(args[0].requestId);
    expires.delete(args[0].requestId);
    headroom = Math.min(headroom, (deadline ?? 0) - Date.now());
    return reserve(...args);
  };
  offers.generate(async (args) => {
    const id = context.getStore();
    const start = performance.now();
    peak = Math.max(peak, ++active);
    let paused = 0;
    try {
      const answer = await engine.generate({
        ...args,
        onText: async (text) => {
          const at = performance.now();
          try {
            await args.onText?.(text);
          } finally {
            const wait = performance.now() - at;
            longestCallback = Math.max(longestCallback, wait);
            paused += wait;
          }
        },
      });
      const end = performance.now();
      model.push(end - start - paused);
      callbacks.push(paused);
      if (id) times.set(id, end);
      backlog = Math.max(backlog, times.size);
      return answer;
    } finally {
      active--;
    }
  });
  const accept = seller.acceptBlock.bind(seller);
  seller.acceptBlock = async (...args) => {
    const ack = await accept(...args);
    if (args[0].terminal) {
      const id = args[0].bill.requestId;
      const at = times.get(id);
      if (at !== undefined) terminal.push(performance.now() - at);
      times.delete(id);
    }
    return ack;
  };
  return (complete: boolean) => {
    if (!complete)
      return {
        peak,
        backlog,
        headroom,
        budget,
        longestCallback: Math.ceil(longestCallback),
      };
    assert.equal(model.length, count);
    assert.equal(times.size, 0);
    assert.equal(expires.size, 0);
    assert.ok(Number.isFinite(headroom) && Number.isFinite(budget));
    assert.ok(
      headroom > 0,
      'Minimum reservation margin in ms: ' + String(headroom),
    );
    return {
      ...terminalSummary(profile, peak, backlog, terminal),
      headroom,
      budget,
      longestCallback: Math.ceil(longestCallback),
      model: percentiles(model),
      callbacks: percentiles(callbacks),
    };
  };
}

async function measure(
  t: TestContext,
  engine: Engine,
  channel: Channel,
  peer: boolean,
) {
  const { buyer, f, quote, meter, refresh } = channel;
  const inputTokens = meter.chat(messages);
  assert.equal(inputTokens, 31);
  const metrics = peer ? stages(channel, engine) : undefined;
  const trace = peer ? traceLaunch(f, []) : undefined;
  const start = performance.now();
  const order: number[] = [];
  const first: number[] = [];
  const total: number[] = [];
  const charges: number[] = [];
  const starts: number[] = [];
  let firstRefill = Infinity;
  let lastLaunch = 0;
  async function run(i: number) {
    const maxTokens = lengths[i % lengths.length]!;
    const input = { messages, maxTokens };
    const begin = performance.now();
    if (intervalMs) starts[i] = begin - start;
    if (i === width) firstRefill = begin - start;
    lastLaunch = begin - start;
    let streamed = '';
    const onText = async (text: string) => {
      if (!streamed && text) first.push(performance.now() - begin);
      streamed += text;
    };
    if (peer) refresh();
    const signed = peer ? await quote(i + 2, maxTokens) : undefined;
    if (signed) {
      order.push(i);
      trace?.register(signed);
    }
    const answer = signed
      ? await buyer.execute(signed, input, t.signal, onText)
      : await engine.generate({
          ...input,
          inputTokens,
          reasoning: REASONING_LEVELS.OFF,
          signal: t.signal,
          onText,
        });
    total.push(performance.now() - begin);
    assert.ok(streamed.length && answer.text === streamed);
    const tokens = meter.count(streamed);
    assert.equal(tokens, maxTokens);
    charges[i] = (inputTokens + tokens) * 8;
  }
  let active = 0;
  let requestPeak = 0;
  const results = await issueBurst(count, width, async (index) => {
    if (intervalMs) {
      const due = start + index * intervalMs;
      let wait = due - performance.now();
      while (wait > 0) {
        await delay(Math.ceil(wait), undefined, { signal: t.signal });
        wait = due - performance.now();
      }
    }
    requestPeak = Math.max(requestPeak, ++active);
    try {
      await run(index);
    } finally {
      active--;
    }
  }).finally(() => trace?.restore());
  const elapsed = Math.round(performance.now() - start);
  const proof = trace?.report(
    order.map((i) => results[i]!),
    1016,
    f.buyer.snapshot(),
    f.seller().snapshot(),
    order.map((i) => charges[i]!),
  );
  const failed = results.filter((r) => r.status === 'rejected');
  if (failed.length) {
    const codes = new Map<string, number>();
    const phases = new Map<string, number>();
    for (const records of channel.failures.values()) {
      for (const record of records) {
        const label = record.phase + '/' + record.code;
        phases.set(label, (phases.get(label) ?? 0) + 1);
      }
    }
    for (const row of failed) {
      const code = failureCode(row.reason, peer) ?? 'unknown';
      codes.set(code, (codes.get(code) ?? 0) + 1);
    }
    t.diagnostic(
      JSON.stringify({
        peer,
        started: results.length,
        failed: failed.length,
        codes: Object.fromEntries(codes),
        diagnostics: Object.fromEntries(phases),
        timing: metrics?.(false),
        proof,
      }),
    );
    assert.fail('Incomplete rolling load');
  }
  assert.equal(results.length, count);
  const arrivals = arrivalSummary(profile, requestPeak, starts);
  assert.equal(active, 0);
  assert.equal(first.length, count);
  assert.equal(total.length, count);
  assert.ok(firstRefill > 0 && lastLaunch < elapsed);
  if (peer) assert.ok(proof?.matches && order.length === count);
  const phases = metrics?.(true);
  const max = Math.max(...total);
  if (phases) assert.ok(max < phases.budget);
  const charged = charges.reduce((sum, c) => sum + c, 0);
  assert.equal(charged, profile.charged);
  return {
    peer,
    elapsed,
    requestPeak,
    arrivals,
    budgetMarginMs: phases && Math.floor(phases.budget - max),
    firstRefill: Math.round(firstRefill),
    lastLaunch: Math.round(lastLaunch),
    first: percentiles(first),
    total: percentiles(total),
    phases,
    charged,
  };
}

const rolling = width === 32 ? 'H87 rolling 32' : 'H62 rolling 500';
for (const ollama of [true, false]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  void test(
    (intervalMs ? 'H87 paced' : rolling) + ' with variable lengths on ' + name,
    { timeout: timeoutMs },
    async (t) => {
      const engine = await launch(t, ollama, { slots: 32, timeoutMs });
      const session = await qwenChannel(t, engine, width, {
        timeoutMs,
        requestsPerMinute: profile.requestsPerMinute,
        observeFailures: true,
      });
      const { f, meter, quote, buyer, offers } = session;
      const id = f.buyer.snapshot().channelId;
      assert.ok(id);
      const input = { messages, maxTokens: 96 };
      await engine.generate({
        ...input,
        inputTokens: meter.chat(messages),
        reasoning: REASONING_LEVELS.OFF,
        signal: t.signal,
      });
      const warm = await buyer.execute(await quote(1, 96), input, t.signal);
      assert.equal(meter.count(warm.text), 96);
      const direct = await measure(t, engine, session, false);
      const iroh = await measure(t, engine, session, true);
      assert.equal(offers.generations(), count + 1);
      const paid = String(1016 + iroh.charged);
      for (const side of [f.buyer, f.seller()]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, id);
        assert.equal(snapshot.reservedAtomic, '0');
        assert.equal(snapshot.cumulativeAtomic, paid);
      }
      await buyer.disconnect();
      await buyer.settled();
      const closed = await f.seller().close();
      assert.equal(closed.chargedAtomic, paid);
      assert.equal(closed.refundedAtomic, profile.refund);
      assert.equal(
        (await f.buyer.reconcile(f.observe))?.transaction,
        closed.transaction,
      );
      assert.equal(await f.balance(f.terms.buyer), profile.balance);
      t.diagnostic(
        JSON.stringify({
          name,
          width,
          count,
          requestsPerMinute: profile.requestsPerMinute,
          paid,
          refund: closed.refundedAtomic,
          direct,
          iroh,
        }),
      );
    },
  );
}
