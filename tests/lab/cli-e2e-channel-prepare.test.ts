import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { FREE_OUTPUT_TOKENS, HTTP_STATUS, ROUTES } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { CHAT_ROOMY_CEILINGS } from '../support/cli-e2e-chat';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { PINNED_TEXTS } from '../support/cli-e2e-refusals';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { cliE2eTokenizer } from '../support/cli-e2e-tokenizer';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { contractCompletion } from '../support/fake-openai';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type BuyerSetup =
  Parameters<CliE2eHost['buyer']> extends [unknown, ...infer Rest]
    ? Rest
    : never;

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

const ONE_USDC = '1000000';

void test(
  'a channel prepared before the first question makes that question open no channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
      });
      await buyer.start(['--seller', seller.role.nodeId, '--prepare']);
      const [prepared] = await cliE2eUntil(
        async () => {
          const rows = await buyer.pool();
          const [row] = rows;
          return row?.stored?.snapshot.state === 'open' &&
            row.requestId === null
            ? rows
            : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      const channelId = prepared?.stored?.snapshot.channelId;
      assert.ok(channelId);
      assert.equal(prepared?.requestId, null);
      const sent = host.chain.sent().length;

      const reply = await buyer.ask('short question one');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.continuation, undefined);
      assert.equal(host.chain.sent().length, sent);

      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.channelId, channelId);
      assert.equal(pool[0]!.stored?.snapshot.state, 'open');
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a channel prepared for a model the buyer counts itself answers a question of the default length',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const counter = await cliE2eTokenizer(
      process.env.GYBLOS_TEST_TOKENIZER_HOME,
    );
    const host = await cliE2eHost(counter.env);
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        CLI_E2E.sellerLamports,
        contractCompletion('ok'),
        { model: MODEL_IDS.QWEN3_0_6B, beforeStart: ['tokenizer'] },
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.selection.modelId = MODEL_IDS.QWEN3_0_6B;
        config.request.maxTokens = FREE_OUTPUT_TOKENS.default;
      });
      const setup = await buyer.run(['tokenizer']);
      assert.equal(setup.code, 0, setup.stderr);
      await buyer.start(['--seller', seller.role.nodeId, '--prepare']);
      const prepared = await cliE2eUntil(
        async () => {
          const [row] = await buyer.pool();
          return row?.stored?.snapshot.state === 'open' &&
            row.requestId === null
            ? row.stored.snapshot.channelId
            : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      const sent = host.chain.sent().length;

      const response = await fetch(buyer.url + ROUTES.inference, {
        method: 'POST',
        signal: AbortSignal.timeout(CLI_E2E.stepMs),
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: MODEL_IDS.QWEN3_0_6B,
          messages: [{ role: 'user', content: 'a normal question' }],
        }),
      });
      const reply = await response.text();
      assert.equal(response.status, HTTP_STATUS.ok, reply);
      assert.ok(reply.includes(CONTRACT_TEXT.join('')), reply);
      assert.equal(seller.generations(), 1);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot.channelId, prepared);
      assert.notEqual(pool[0]!.stored?.snapshot.cumulativeAtomic, '0');
      assert.equal(pool[0]!.uncertain, false);
      assert.equal(host.chain.sent().length, sent);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
      await counter.close();
    }
  },
);

void test(
  'after the seller idle-closes a prepared channel the next question opens one new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: '500',
      [CLI_E2E_ENV.pollMs]: '500',
      [CLI_E2E_ENV.readinessTickMs]: '30000',
    });
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      await buyer.start(['--seller', seller.role.nodeId, '--prepare']);
      const prepared = await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return entry?.stored?.snapshot.state === 'open' &&
            entry.requestId === null
            ? entry.stored.snapshot.channelId
            : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      await host.advance(BATCH_SESSION_DEFAULTS.unusedIdleMs + 1000);
      await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return entry?.stored?.snapshot.state === 'closed' &&
            entry.refundedAtomic === ONE_USDC
            ? true
            : undefined;
        },
        () =>
          buyer.current().finished()?.stderr ??
          seller.current().finished()?.stderr,
        'the idle close and full refund before expiry',
      );
      assert.equal(await buyer.balance(), funded);
      await cliE2eListed(host, seller);
      const sent = host.chain.sent().length;
      const reply = await buyer.ask('short question after the idle close');
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      const [next] = await buyer.pool();
      assert.ok(next?.stored);
      assert.notEqual(next.stored.snapshot.channelId, prepared);
      assert.equal(next.stored.snapshot.state, 'open');
      assert.equal(next.uncertain, false);
      assert.equal(host.chain.sent().length, sent + 1);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'start --prepare prints the reason a refused question gets',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const refusals = async (chosen: Seller, ...setup: BuyerSetup) => {
        const buyer = await host.buyer([chosen], ...setup);
        const running = await buyer.start([
          '--seller',
          chosen.role.nodeId,
          '--prepare',
        ]);
        const line = await cliE2eUntil(
          async () =>
            running.stderr().match(/^Channel not prepared: .*$/m)?.[0],
          () => running.finished()?.stderr,
          'the refused preparation',
        );
        const { error } = await buyer.ask('question for the same reason');
        assert.equal((await buyer.current().stop()).code, 0);
        return [line, error];
      };
      const sent = host.chain.sent().length;
      assert.deepEqual(await refusals(seller), [
        `Channel not prepared: PINNED_SELLER_REJECTED. ${PINNED_TEXTS.configuredPrice}`,
        'PINNED_SELLER_REJECTED',
      ]);
      const roomy: BuyerSetup[0] = (config) => {
        config.request.priceCeilings = CHAT_ROOMY_CEILINGS;
      };
      assert.deepEqual(await refusals(seller, roomy, { usdcAtomic: 0n }), [
        'Channel not prepared: INSUFFICIENT_WALLET_BALANCE. The wallet cannot fund the channel deposit; fund its deposit_address and resend the request.',
        'INSUFFICIENT_WALLET_BALANCE',
      ]);
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      assert.deepEqual(await refusals(free), [
        "Channel not prepared: PAID_EXECUTION_NOT_PAID. The seller's quote is not a paid offer.",
        undefined,
      ]);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
