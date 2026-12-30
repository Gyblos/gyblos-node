import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import { cliE2eQuestions } from '../support/cli-e2e-ask';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eSellerSummary } from '../support/cli-e2e-seller-channel';
import { cliE2eTokenizer } from '../support/cli-e2e-tokenizer';
import { journeyChat } from '../support/desktop-journey-chat';
import { journeyNetwork } from '../support/desktop-journey-network';
import { journeyReport } from '../support/desktop-journey-report';
import { begin } from '../support/desktop-journey-steps';
import { pausableEngine } from './channel-engine-pause';
import { localEngineEndpoint } from './channel-engines';

async function localSeller(t: TestContext, ollama: boolean) {
  const { model, base } = await localEngineEndpoint(t, ollama);
  return {
    engine: { base, seen: [], close: async () => {} },
    upstreamModel: model,
    slots: 4,
    sessionWindow: 4,
    model: MODEL_IDS.QWEN3_0_6B,
    beforeStart: ['tokenizer'],
  };
}
const question = 'What is the capital of France? Answer in one word.';
void test(
  'CLI seller and buyer with Ollama on a local channel',
  { timeout: 160000 },
  async (t) => {
    const counter = await cliE2eTokenizer();
    t.after(() => counter.close());
    const host = await cliE2eHost(counter.env);
    t.after(() => host.close());
    const offer = await localSeller(t, true);
    const deferred = await pausableEngine(t, offer.engine.base);
    offer.engine.base = deferred.base;
    const seller = await host.seller(
      CLI_E2E_OFFERS.PAID,
      CLI_E2E_PRICES.LOW,
      undefined,
      undefined,
      offer,
    );
    const model = MODEL_IDS.QWEN3_0_6B;
    const buyer = await host.buyer([seller], (config) => {
      config.request.selection.modelId = model;
    });
    assert.equal((await buyer.run(['tokenizer'])).code, 0);
    await buyer.start();
    const result = await cliE2eQuestions(buyer, 30000, model).ask(question);
    assert.equal(result.error, undefined);
    assert.equal(result.execution, 'paid');
    assert.ok(result.content?.toLowerCase().includes('paris'));
    assert.ok(result.payment && BigInt(result.payment.approvedAtomic) > 0n);
    assert.equal((await buyer.pool())[0]?.stored?.blockWindow, 4);
    const channel = (await buyer.pool())[0]?.stored?.snapshot.channelId;
    assert.ok(channel);
    const sent = host.chain.sent().length;
    await buyer.current().stop('SIGKILL');
    await buyer.start();
    const resumed = await cliE2eQuestions(buyer, 30000, model).ask(
      question.replace('France', 'Germany'),
    );
    assert.equal(resumed.error, undefined);
    assert.ok(resumed.payment && BigInt(resumed.payment.approvedAtomic) > 0n);
    const client = cliE2eQuestions(buyer, 30000, model);
    const peers = await Promise.all(
      ['Italy', 'Spain', 'Japan', 'China'].map((country) =>
        client.ask(question.replace('France', country)),
      ),
    );
    for (const reply of peers) {
      assert.equal(reply.error, undefined);
      assert.ok(reply.payment && BigInt(reply.payment.approvedAtomic) > 0n);
    }
    assert.equal((await buyer.pool())[0]?.stored?.snapshot.channelId, channel);
    assert.equal(host.chain.sent().length, sent);
    const before = (await buyer.pool())[0]!.stored!.snapshot.cumulativeAtomic;
    const held = deferred.pauseNext();
    const interrupted = client
      .ask('Count from one to a hundred using words.', undefined, 128)
      .then(
        (reply) => !!reply.error,
        () => true,
      );
    await Promise.race([
      held,
      interrupted.then(() =>
        assert.fail('Stream ended before the first engine bytes'),
      ),
    ]);
    const local = (await buyer.pool())[0]!.stored!;
    const remote = await cliE2eSellerSummary(seller.home.environment);
    assert.ok(local.availableBlockSlot && local.pendingRequestId);
    assert.equal(remote.pendingRequestId, local.pendingRequestId);
    assert.equal(remote.snapshot.channelId, channel);
    assert.equal(remote.snapshot.cumulativeAtomic, before);
    assert.equal(remote.snapshot.reservedAtomic, local.snapshot.reservedAtomic);
    assert.ok(BigInt(remote.snapshot.reservedAtomic) > 0n);
    assert.equal(remote.recoverable, false);
    await buyer.current().stop('SIGKILL');
    assert.ok(await interrupted);
    await buyer.start();
    const deadline = Date.now() + 25000;
    for (;;) {
      const row = (await buyer.pool())[0]!;
      if (!row.uncertain && !row.stored?.pending) {
        assert.equal(row.stored?.snapshot.cumulativeAtomic, before);
        assert.equal(row.stored?.snapshot.reservedAtomic, '0');
        break;
      }
      if (Date.now() >= deadline) {
        const peer = await cliE2eSellerSummary(seller.home.environment);
        t.diagnostic(
          JSON.stringify({
            buyerPending: row.stored?.pending,
            buyerUncertain: row.uncertain,
            sellerPending: peer.pending,
            sellerRecoverable: peer.recoverable,
            held: peer.snapshot.reservedAtomic,
          }),
        );
        assert.fail('Unresolved unsigned reservation');
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const recovered = await cliE2eSellerSummary(seller.home.environment);
    assert.equal(recovered.snapshot.cumulativeAtomic, before);
    assert.equal(recovered.snapshot.reservedAtomic, '0');
    assert.equal(recovered.snapshot.channelId, channel);
    assert.equal(host.chain.sent().length, sent);
    assert.deepEqual(host.chain.errors(), []);
  },
);
void test(
  'Electron desktop chat with a local llama.cpp seller',
  { timeout: 175000 },
  async (t) => {
    await using home = await mkdtempDisposable(
      join(tmpdir(), 'gyb-app-channel-'),
    );
    await using resources = new AsyncDisposableStack();
    const directory = home.path;
    const model = MODEL_IDS.QWEN3_0_6B;
    const counter = await cliE2eTokenizer();
    resources.defer(() => counter.close());
    const network = await journeyNetwork(directory, {
      models: [model],
      environment: counter.env,
      localSeller: await localSeller(t, false),
    });
    resources.defer(() => network.close());
    const report = journeyReport(directory, network);
    const { journey } = await begin(network, report);
    try {
      const { screen } = journey;
      assert.ok(journey.address);
      process.stdout.write('# Desktop · Billing overview\n');
      await screen.open('Billing');
      assert.ok(
        await screen.paidLimits('0.01', '2', '3'),
        'Paid limits were not saved',
      );
      await report.capture(screen, 'paid-limits');
      const chat = journeyChat(screen, report, network);
      process.stdout.write('# Desktop · Chat model menu\n');
      assert.ok(await chat.pick(model));
      process.stdout.write(
        '# Desktop · Check seller price and composer readiness\n',
      );
      assert.ok(
        await screen.until(
          async () =>
            (await screen.exists(
              `button[aria-label="Choose composer model: ${model}"] .model-trigger-price`,
            )) &&
            (await screen.model()).includes('$1.04 / $2.08') &&
            (await screen.note()).startsWith('Enter to send'),
          25000,
        ),
        'The selected paid seller is not ready',
      );
      await report.capture(screen, 'paid-seller');
      process.stdout.write('# Desktop · Send question\n');
      await chat.send(question);
      process.stdout.write('# Desktop · Check assistant response and cost\n');
      assert.ok(
        await screen.until(
          async () =>
            /\bParis\b/i.test(await screen.answer()) &&
            (await screen.answerCost()) !== null,
          30000,
        ),
        'Expected the completed assistant response and its cost',
      );
      await report.capture(screen, 'paid-answer');
      const charged = await network.sellerCharged(model);
      assert.ok(charged > 0n && charged <= 10_000n);
      assert.equal(await screen.answerCost(), charged);
      assert.equal(await network.sellerWindow(model), 4);
      assert.equal(await network.blocked(), '');
      assert.deepEqual(network.host.chain.errors(), []);
    } finally {
      await report.unwatch();
    }
  },
);
