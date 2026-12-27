import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PROTOCOL_FEE } from '@gyblos/config';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { chatApprovals, chatQuestions } from '../support/cli-e2e-chat';
import { cliE2eSendSignal } from '../support/cli-e2e-clock';
import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { FEE_PAYER_REFUSAL } from '../support/cli-e2e-refusals';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ONE_USDC = '1000000';
const WALLET_BELOW_DEPOSIT = 999_171n;
const WALLET_FOR_TWO_OPENINGS = 1_500_000n;
const FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT = 4_000_000n;
const LEFT_BY_FIRST = '500000';
const QUESTION = 'synthetic confirmed question';
const atomic = (usd: string) => usdcToAtomic(usd).toString();
const listed = (usd: string) =>
  grossAtomicPerMtok(atomic(usd), PROTOCOL_FEE.bps);
const CEILINGS = {
  inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
};
const LISTED_LOW = {
  inputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: listed(CLI_E2E_PRICES.LOW.output),
};

function confirmedChoice(seller: {
  role: { owner: string; nodeId: string };
}): BuyerSellerChoice {
  return {
    owner: seller.role.owner,
    nodeId: seller.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    ...LISTED_LOW,
  };
}

async function sellersFor(
  host: CliE2eHost,
  options: { usdcAtomic?: bigint; feePayer?: bigint; idle?: boolean } = {},
) {
  const { usdcAtomic = WALLET_FOR_TWO_OPENINGS, feePayer, idle } = options;
  const paid = (lamports?: bigint) =>
    host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW, lamports);
  const first = await paid(feePayer);
  const second = await paid();
  const third = idle ? await paid() : undefined;
  const buyer = await host.buyer(
    [first, second, ...(third ? [third] : [])],
    (config) => {
      config.request.maxAtomic = ONE_USDC;
      config.request.priceCeilings = CEILINGS;
      config.session = { ...config.session!, depositAtomic: ONE_USDC };
    },
    {
      desktopChosenPrices: true,
      usdcAtomic: usdcAtomic + (third ? BigInt(ONE_USDC) : 0n),
    },
  );
  await buyer.start();
  if (third) {
    const reply = await buyer.ask(QUESTION, confirmedChoice(third));
    assert.equal(reply.execution, 'paid', JSON.stringify(reply));
  }
  return { first, second, third, buyer };
}

function holdNextDeposit(host: CliE2eHost) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const { arrive, arrived: sent } = cliE2eSendSignal();
  host.chain.beforeSend(async () => {
    arrive();
    await held;
  });
  return { sent, release };
}

async function channelWith(
  buyer: Awaited<ReturnType<CliE2eHost['buyer']>>,
  seller: { role: { nodeId: string } },
) {
  return (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === seller.role.nodeId,
  );
}

async function assertOpen(...args: Parameters<typeof channelWith>) {
  const row = await channelWith(...args);
  assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
}

void test(
  'a wallet below the default deposit opens its channel with the whole balance and pays the question',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer(
        [seller],
        (config) => {
          config.request.maxAtomic = ONE_USDC;
          config.session = { ...config.session!, depositAtomic: ONE_USDC };
        },
        { usdcAtomic: WALLET_BELOW_DEPOSIT },
      );
      await buyer.start();
      const reply = await buyer.ask('short question one');
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.depositAtomic, String(WALLET_BELOW_DEPOSIT));
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.terms.depositAtomic, String(WALLET_BELOW_DEPOSIT));
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'two sellers opened at once share a wallet short of two deposits: the second channel takes what the first left',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { first, second, buyer } = await sellersFor(host);
      const replies = await Promise.all(
        [first, second].map((seller) =>
          buyer.ask(QUESTION, confirmedChoice(seller)),
        ),
      );
      for (const reply of replies)
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      const pool = await buyer.pool();
      assert.equal(pool.length, 2);
      assert.deepEqual(pool.map((entry) => entry.terms.depositAtomic).sort(), [
        ONE_USDC,
        LEFT_BY_FIRST,
      ]);
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

for (const { opened, idle } of [
  { opened: 'asked', idle: false },
  { opened: 'prepared', idle: false },
  { opened: 'prepared', idle: true },
])
  void test(
    `a second seller opened before the deposit of ${opened === 'asked' ? 'a first question' : 'a prepared channel'} lands takes what it leaves${idle ? ' and keeps an idle channel open' : ''}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      let release = () => {};
      try {
        const { first, second, third, buyer } = await sellersFor(host, {
          idle,
        });
        const held = holdNextDeposit(host);
        release = held.release;
        const ask = (seller: typeof first) =>
          buyer.ask(QUESTION, confirmedChoice(seller));
        const early = (reply: Awaited<ReturnType<typeof ask>>) =>
          assert.fail(`answered before its deposit: ${JSON.stringify(reply)}`);
        const earlier = opened === 'asked' ? ask(first) : undefined;
        if (!earlier) await buyer.prepare(confirmedChoice(first));
        await Promise.race([
          held.sent,
          ...(earlier ? [earlier.then(early)] : []),
        ]);
        const later = ask(second);
        const allocated = cliE2eUntil(
          async () => (await channelWith(buyer, second))?.terms.depositAtomic,
          () => buyer.current().finished()?.stderr,
          'the second allocation',
        );
        assert.equal(
          await Promise.race([allocated, later.then(early)]),
          LEFT_BY_FIRST,
        );
        release();
        for (const reply of await Promise.all([
          ...(earlier ? [earlier] : []),
          later,
        ]))
          assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        if (third) await assertOpen(buyer, third);
        assert.equal(await buyer.balance(), 0n);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        release();
        await host.close();
      }
    },
  );

for (const idle of [false, true])
  void test(
    `a deposit its seller refused to send leaves the whole wallet to the next seller${idle ? ' and keeps an idle channel open' : ''}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const { first, second, third, buyer } = await sellersFor(host, {
          usdcAtomic: BigInt(ONE_USDC),
          feePayer: FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
          idle,
        });
        const refused = await buyer.ask(QUESTION, confirmedChoice(first));
        assert.ok('error' in refused, JSON.stringify(refused));
        assert.equal(refused.error, SESSION_CODES.FEE_PAYER_RENT);
        const reply = await buyer.ask(QUESTION, confirmedChoice(second));
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        assert.equal(reply.payment?.depositAtomic, ONE_USDC);
        if (third) await assertOpen(buyer, third);
        assert.equal(await buyer.balance(), 0n);
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'a new chat command pays the next seller after the last one was refused by its seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const first = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
      );
      const second = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([first, second], undefined, {
        usdcAtomic: BigInt(ONE_USDC),
      });
      const chat = (seller: typeof first) =>
        buyer.run(
          ['buyer', 'chat', '--seller', seller.role.nodeId],
          chatQuestions(QUESTION),
        );
      const refused = await chat(first);
      const shown = refused.stdout + refused.stderr;
      assert.match(shown, new RegExp(SESSION_CODES.FEE_PAYER_RENT));
      assert.ok(shown.includes(FEE_PAYER_REFUSAL), shown);
      const paid = await chat(second);
      assert.equal(paid.code, 0, paid.stdout + paid.stderr);
      assert.equal(chatApprovals(paid.stdout)[0]?.depositAtomic, ONE_USDC);
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a prepared channel nobody has used yet leaves the rest of the wallet to a second seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { first, second, buyer } = await sellersFor(host);
      await buyer.prepare(confirmedChoice(first));
      await cliE2eUntil(
        async () => {
          const row = await channelWith(buyer, first);
          return (
            (row?.stored?.snapshot.state === 'open' &&
              row.requestId === null &&
              !row.stored.openingPending) ||
            undefined
          );
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      const reply = await buyer.ask(QUESTION, confirmedChoice(second));
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.depositAtomic, LEFT_BY_FIRST);
      await assertOpen(buyer, first);
      assert.equal(await buyer.balance(), 0n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
