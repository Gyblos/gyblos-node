import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { CHAT_TURN_STATUSES } from '@gyblos/buyer/constants';
import { OPENAI_THINKING_SWITCHES } from '@gyblos/engine-openai/constants';
import { createOpenAiEngine } from '@gyblos/engine-openai/engine';
import { reportTurn } from '@gyblos/node-app/buyer-chat-report';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { listedPrices } from '@gyblos/node/seller-offer';
import {
  channelDeposit,
  sessionApproval,
} from '@gyblos/node/session-accounting';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import {
  FREE_CHAT_ROLES,
  OFFER_PRICING_KINDS,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { DIAGNOSTIC_STEP_CODES } from '@gyblos/runtime/constants';
import {
  createRequestTimer,
  runWithRequestTimer,
} from '@gyblos/runtime/request-timing';
import { TRANSPORT_ROUTES } from '@gyblos/transport-iroh/constants';

import { benchmark } from '../../lab/tools/gyblos-benchmark-29';
import { contextTokens, tokenizer } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';
import {
  benchmarkReceipts,
  checkRecoveredReceipts,
  remainingBudget,
  type BenchmarkSample,
} from './multiplychain-recovery';

const timeoutMs = 3_600_000;
const maxTokens = 128;
const served = 'Qwen3-0.6B';

function vllm() {
  const port = Number(process.env.GYBLOS_LAB_VLLM_PORT);
  assert.ok(Number.isInteger(port) && port > 1023 && port <= 65535);
  return createOpenAiEngine({
    base: 'http://127.0.0.1:' + port + '/v1',
    model: served,
    contextTokens,
    recountable: true,
    thinking: OPENAI_THINKING_SWITCHES.CHAT_TEMPLATE,
  });
}

async function inputs(count: number) {
  const script = await benchmark(['input', String(count)], Readable.from([]));
  const turns = script.split('\n/new\n');
  assert.equal(turns.length, count);
  return turns.map((content) => ({
    messages: [{ role: FREE_CHAT_ROLES.USER, content }],
    maxTokens,
  }));
}

async function direct(engine: ReturnType<typeof vllm>, signal: AbortSignal) {
  const meter = await tokenizer();
  const samples = [];
  for (const count of [1, 6]) {
    for (const input of await inputs(count)) {
      const inputTokens = meter.chat(input.messages);
      let firstTextMs: number | undefined;
      let streamed = '';
      const started = performance.now();
      const result = await engine.generate({
        ...input,
        inputTokens,
        reasoning: REASONING_LEVELS.OFF,
        signal,
        onText: async (text) => {
          if (text) firstTextMs ??= Math.floor(performance.now() - started);
          streamed += text;
        },
      });
      const totalMs = Math.floor(performance.now() - started);
      assert.ok(
        firstTextMs !== undefined && firstTextMs <= totalMs && totalMs > 0,
      );
      assert.ok(
        streamed.trim() && result.text === streamed && !result.reasoning,
      );
      const output = meter.count(streamed);
      assert.ok(output > 0 && output <= maxTokens);
      samples.push({
        firstTextMs,
        totalMs,
        input: inputTokens,
        output,
        reportedInput: result.usage.inputTokens,
        reportedOutput: result.usage.outputTokens,
        outputTps: Number(((1000 * output) / totalMs).toFixed(2)),
      });
    }
  }
  return samples;
}

void test(
  'MultiplyChain local rehearsal on Qwen3-0.6B, one smoke and six serial requests per path',
  { timeout: timeoutMs },
  async (t) => {
    const profile = process.env.GYBLOS_LAB_PAID_PROFILE ?? 'whole';
    assert.ok(['whole', 'sequential', 'window'].includes(profile));
    const engine = vllm();
    assert.equal((await engine.describe()).name, served);
    const [smoke, ...series] = await direct(engine, t.signal);
    t.diagnostic(JSON.stringify({ model: served, direct: { smoke, series } }));
    const width = profile === 'window' ? 2 : 1;
    t.diagnostic('Channel width ' + width + ', client concurrency 1');
    const proof = await benchmarkReceipts();
    const {
      buyer,
      f,
      meter,
      model,
      capabilities,
      offers,
      refresh,
      closeTransport,
    } = await qwenChannel(t, engine, width, {
      identities: proof.identities,
      receipts: proof.receipts,
      receipt: proof.receipt,
      timeoutMs,
      requestsPerMinute: 60,
      wholeResponse: profile === 'whole',
    });
    assert.equal(f.buyer.usesBlocks(), profile !== 'whole');
    t.diagnostic('Approval profile ' + profile);
    const initial = f.buyer.snapshot();
    assert.ok(initial.channelId);
    assert.equal(initial.cumulativeAtomic, '0');
    assert.equal(offers.live.offer.kind, OFFER_PRICING_KINDS.PAID);
    offers.live.offer.prices = {
      inputAtomicPerMtok: '60000',
      outputAtomicPerMtok: '600000',
    };
    const prices = listedPrices(offers.live.offer);
    assert.deepEqual(prices, {
      inputAtomicPerMtok: '62400',
      outputAtomicPerMtok: '624000',
    });
    const depositAtomic = channelDeposit(f.terms, f.buyer);
    assert.equal(depositAtomic, '1000000');
    let index = 0;
    let total = 0n;
    const samples: BenchmarkSample[] = [];
    for (const count of [1, 6]) {
      const base = String(total);
      const documents: Buffer[] = [];
      for (const input of await inputs(count)) {
        refresh();
        const cap = remainingBudget(total);
        const quote = await offers.quote(++index, {
          model,
          capabilities,
          prices,
          maxTokens,
          maxAtomic: cap,
          ...(width > 1 && { blockWindow: width }),
        });
        assert.equal(quote.offer.maxAtomic, cap);
        assert.equal(
          quote.offer.blockWindow,
          profile === 'window' ? width : undefined,
        );
        assert.equal(
          quote.offer.options?.includes(SESSION_BLOCKS.windowOption) ?? false,
          profile === 'window',
        );
        let streamed = '';
        const timer = createRequestTimer();
        timer.route(TRANSPORT_ROUTES.DIRECT);
        const result = await runWithRequestTimer(timer, () =>
          buyer.execute(quote, input, t.signal, async (text) => {
            streamed += text;
          }),
        );
        const timing = timer.seal(DIAGNOSTIC_STEP_CODES.OK);
        assert.ok(timing);
        assert.ok(streamed.trim() && streamed === result.text);
        const usage = {
          input: meter.chat(input.messages),
          output: meter.count(result.text),
        };
        assert.equal(result.usage.inputTokens, usage.input);
        assert.equal(result.usage.outputTokens, usage.output);
        const cumulativeAtomic = f.buyer.snapshot().cumulativeAtomic;
        const approved = BigInt(cumulativeAtomic) - total;
        const weighted =
          BigInt(usage.input) * 62400n + BigInt(usage.output) * 624000n;
        assert.equal(approved, (weighted + 999999n) / 1000000n);
        assert.ok(approved > 0n && approved <= BigInt(cap));
        samples.push({ ...usage, requestId: quote.offer.requestId, approved });
        total += approved;
        for (const side of [f.buyer, f.seller()]) {
          const snapshot = side.snapshot();
          assert.equal(snapshot.channelId, initial.channelId);
          assert.equal(snapshot.cumulativeAtomic, cumulativeAtomic);
          assert.equal(snapshot.reservedAtomic, '0');
        }
        const session = sessionApproval({
          approvedAtomic: String(approved),
          cumulativeAtomic,
          depositAtomic,
        });
        reportTurn(
          {
            status: CHAT_TURN_STATUSES.COMPLETE,
            text: result.text,
            usage,
            reasoningLevel: quote.offer.reasoning,
            payment: {
              verdict: SESSION_VERDICTS.APPROVED,
              charged: null,
              refunded: null,
              session,
            },
          },
          {
            json: true,
            write() {},
            document: (line) => documents.push(Buffer.from(line)),
          },
          timing,
        );
      }
      const csv = await benchmark(
        ['report', String(count), 'iroh', base],
        Readable.from(documents),
      );
      t.diagnostic(
        (count === 1 ? 'Smoke' : 'Series') + ' ' + served + '\n' + csv,
      );
    }
    assert.equal(offers.generations(), 7);
    await buyer.disconnect();
    await buyer.settled();
    await closeTransport();
    const stored = await proof.store(f.root, samples);
    await f.buyer.dispose();
    await f.seller().dispose();
    const reopened = await createBatchBuyer(f.buyerOptions);
    t.after(() => reopened.dispose());
    const seller = await createBatchSeller(f.sellerOptions);
    t.after(() => seller.dispose());
    for (const side of [reopened, seller]) {
      const row = side.snapshot();
      assert.equal(row.channelId, initial.channelId);
      assert.equal(row.cumulativeAtomic, String(total));
      assert.equal(row.reservedAtomic, '0');
    }
    const recovered = await checkRecoveredReceipts(
      stored,
      initial.channelId,
      samples,
    );
    assert.equal(recovered, 7);
    assert.equal(await f.balance(f.terms.buyer), 1000000n);
    const close = await seller.close();
    assert.equal(close.chargedAtomic, String(total));
    assert.equal(close.refundedAtomic, String(BigInt(depositAtomic) - total));
    assert.equal(
      (await reopened.reconcile(f.observe))?.chargedAtomic,
      String(total),
    );
    const balance = await f.balance(f.terms.buyer);
    assert.equal(balance, 2000000n - total);
    assert.equal(offers.generations(), 7);
    t.diagnostic(
      JSON.stringify({
        recovered,
        buyerBalance: String(balance),
        maxSpend: remainingBudget(0n),
        depositAtomic,
        chargedAtomic: close.chargedAtomic,
        refundedAtomic: close.refundedAtomic,
      }),
    );
  },
);
