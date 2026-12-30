import assert from 'node:assert/strict';
import { mkdtempDisposable, readFile, writeFile } from 'node:fs/promises';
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
import { begin } from '../support/desktop-journey-setup';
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

void test(
  'H99 CLI negotiates a new channel profile with the same buyer and seller after final settlement',
  { timeout: 160000 },
  async (t) => {
    const counter = await cliE2eTokenizer();
    t.after(() => counter.close());
    const host = await cliE2eHost(counter.env);
    t.after(() => host.close());
    const offer = await localSeller(t, false);
    const seller = await host.seller(
      CLI_E2E_OFFERS.PAID,
      CLI_E2E_PRICES.LOW,
      undefined,
      undefined,
      { ...offer, sessionWindow: undefined },
    );
    const model = offer.model;
    const buyer = await host.buyer([seller], (config) => {
      config.request.selection.modelId = model;
    });
    assert.equal((await buyer.run(['tokenizer'])).code, 0);
    const config = seller.env.GYBLOS_CONFIG;
    assert.ok(config);
    const initial = await readFile(config, 'utf8');
    const funded = await buyer.balance();
    let spent = 0n;
    const channels = new Set<string>();
    const client = cliE2eQuestions(buyer, 30000, model);
    for (const [index, width] of [undefined, 4, 2, undefined].entries()) {
      if (index) {
        assert.equal((await seller.current().stop()).code, 0);
        await writeFile(
          config,
          width
            ? initial.replace('[limits]', '[limits]\nsession_window = ' + width)
            : initial,
        );
        await seller.start();
      }
      await buyer.start();
      const before = host.chain.sent().length;
      const reply = await client.ask(question);
      assert.equal(reply.error, undefined);
      assert.equal(reply.execution, 'paid');
      assert.ok(reply.payment && BigInt(reply.payment.approvedAtomic) > 0n);
      assert.equal(host.chain.sent().length, before + 1);
      const [entry] = await buyer.pool();
      const opened = entry?.stored;
      assert.ok(opened?.snapshot.channelId);
      assert.equal(opened.blockWindow, width);
      assert.equal(
        opened.snapshot.cumulativeAtomic,
        reply.payment.approvedAtomic,
      );
      assert.equal(BigInt(entry?.priorSpentAtomic ?? '0'), spent);
      assert.equal(opened.snapshot.reservedAtomic, '0');
      assert.ok(!channels.has(opened.snapshot.channelId));
      channels.add(opened.snapshot.channelId);
      const remote = await cliE2eSellerSummary(seller.home.environment);
      assert.equal(remote.snapshot.channelId, opened.snapshot.channelId);
      assert.equal(remote.blockWindow, width);
      assert.equal((await buyer.current().stop()).code, 0);
      const close = await buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId.slice(0, 8),
      ]);
      assert.equal(close.code, 0);
      const [closed] = await buyer.pool();
      assert.equal(closed?.stored?.snapshot.state, 'closed');
      assert.equal(closed.uncertain, false);
      spent += BigInt(reply.payment.approvedAtomic);
      assert.equal(await buyer.balance(), funded - spent);
      t.diagnostic(
        JSON.stringify({
          width: width ?? 1,
          closed: channels.size,
          spent: spent.toString(),
        }),
      );
    }
    assert.equal(host.externalBlocked(), false);
  },
);
