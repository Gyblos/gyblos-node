import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { PROTOCOL_FEE, ROLE_KEY_FILES, rolePathIn } from '@gyblos/config';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import {
  BUYER_API,
  parsePaidChannelEligibility,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';
import { grossAtomicPerMtok } from '@gyblos/protocol/payment-binding';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const DEPOSIT = 1_000_000n;
const FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT = 4_000_000n;
const RESCUE_FEE_PAYER = 50_000_000n;

const atomic = (usd: string) => usdcToAtomic(usd).toString();
const AUTO_CEILINGS = {
  inputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.input),
  outputAtomicPerMtok: atomic(CLI_E2E_PRICES.LOW.output),
};
const LISTED = {
  inputAtomicPerMtok: grossAtomicPerMtok(
    atomic(CLI_E2E_PRICES.HIGH.input),
    PROTOCOL_FEE.bps,
  ),
  outputAtomicPerMtok: grossAtomicPerMtok(
    atomic(CLI_E2E_PRICES.HIGH.output),
    PROTOCOL_FEE.bps,
  ),
};

function confirmedChoice(paid: {
  role: { owner: string; nodeId: string };
}): BuyerSellerChoice {
  return {
    owner: paid.role.owner,
    nodeId: paid.role.nodeId,
    modelId: CLI_E2E_MODEL,
    variant: null,
    quantization: null,
    contextTokens: CLI_E2E_CONTEXT_TOKENS,
    expiresAt: Date.now() + 10 * 60_000,
    ...LISTED,
  };
}

async function channelEligibility(
  url: string,
  authorization: string,
  choice: BuyerSellerChoice,
) {
  const status: unknown = await (
    await fetch(url + BUYER_API.STATUS_PATH, { headers: { authorization } })
  ).json();
  assert.ok(
    typeof status === 'object' &&
      status !== null &&
      'policyId' in status &&
      typeof status.policyId === 'string',
  );
  const response = await fetch(url + BUYER_API.CHANNEL_ELIGIBILITY_PATH, {
    method: 'POST',
    headers: {
      authorization,
      'content-type': 'application/json',
      'if-match': `"${status.policyId}"`,
    },
    body: JSON.stringify(choice),
  });
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  return parsePaidChannelEligibility(value);
}

void test(
  'a declared-usage model confirmed in the desktop above the auto ceilings: open, three paid answers, a restart, then more answers on the same channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    assert.equal(usesPinnedTokenizer(CLI_E2E_MODEL), false);
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.HIGH);
      const buyer = await host.buyer(
        [paid],
        (config: BuyerSelectionConfig) => {
          config.request.priceCeilings = AUTO_CEILINGS;
        },
        { desktopChosenPrices: true },
      );
      const funded = await buyer.balance();
      const choice = confirmedChoice(paid);
      await buyer.start();
      const generations = paid.generations();
      const sentBefore = host.chain.sent().length;
      let total = 0n;
      const answer = async (content: string) => {
        const reply = await buyer.ask(content, choice);
        assert.equal(reply.status, 200, JSON.stringify(reply));
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.content, ANSWER);
        const payment = reply.payment;
        assert.ok(payment);
        assert.equal(payment.verdict, 'approved');
        assert.equal(payment.depositAtomic, String(DEPOSIT));
        total += BigInt(payment.approvedAtomic);
        assert.equal(BigInt(payment.cumulativeAtomic), total);
        const state = await channelEligibility(
          buyer.url,
          `Bearer ${await buyer.token()}`,
          choice,
        );
        assert.equal(state.blocker, null);
        assert.notEqual(state.channelRemainingAtomic, null);
        return state.channelId;
      };

      const channel = await answer('synthetic first confirmed question');
      assert.ok(channel);
      const sentAfterOpen = host.chain.sent().length;
      assert.equal(sentAfterOpen, sentBefore + 1);
      for (const content of [
        'synthetic second confirmed question',
        'synthetic third confirmed question',
      ])
        assert.equal(await answer(content), channel);

      const stopped = await buyer.current().stop();
      assert.equal(stopped.code, 0);
      await buyer.start();
      assert.equal(await answer('synthetic question after restart'), channel);

      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.stored?.snapshot?.channelId, channel);
      assert.equal(
        pool[0]!.stored?.snapshot?.cumulativeAtomic,
        total.toString(),
      );
      assert.equal(pool[0]!.uncertain, false);
      assert.equal(host.chain.sent().length, sentAfterOpen);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.equal(paid.generations(), generations + 4);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer whose payer key is not available refuses a paid request before any send or charge',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller();
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();
      await rm(
        rolePathIn(
          buyer.home.environment,
          P2P_ROLES.BUYER,
          ROLE_KEY_FILES.buyer,
        ),
      );
      await buyer.start();
      const generations = paid.generations();
      const sentBefore = host.chain.sent().length;

      const reply = await buyer.ask('synthetic question without a payer');
      assert.equal(reply.status, 503, JSON.stringify(reply));
      assert.ok('error' in reply);
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(paid.generations(), generations);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a seller whose fee payer starts but cannot pay the channel rent: the opening is refused on chain and nothing is sent or charged',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
      );
      const buyer = await host.buyer([paid]);
      const funded = await buyer.balance();
      await buyer.start();
      const generations = paid.generations();
      const sentBefore = host.chain.sent().length;

      const reply = await buyer.ask(
        'synthetic question with an unpayable rent',
      );
      assert.equal(reply.status, 503, JSON.stringify(reply));
      assert.ok('error' in reply);
      assert.equal(reply.neverSent, true);
      assert.equal(host.chain.sent().length, sentBefore);
      assert.equal(await buyer.balance(), funded);
      assert.equal(paid.generations(), generations);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  '#1249 item 5: the failed opening of a seller whose fee payer cannot pay the rent is reported with its own code',
  {
    skip: NATIVE_CAPABILITY.transportSkip,
    timeout: CLI_E2E.caseMs,
    todo: '#1249 item 5: the failed opening on chain still reports PAYMENT_SESSION_OPENING_PENDING',
  },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
      );
      const buyer = await host.buyer([paid]);
      await buyer.start();

      const reply = await buyer.ask(
        'synthetic question with an unpayable rent',
      );
      assert.equal(reply.status, 503, JSON.stringify(reply));
      assert.ok('error' in reply);
      assert.notEqual(reply.error, 'PAYMENT_SESSION_OPENING_PENDING');
      assert.equal(reply.neverSent, true);
    } finally {
      await host.close();
    }
  },
);

void test(
  '#1249 item 9: after a failed opening whose deposit never landed, funding the fee payer and expiring the blockhash lets the next paid request open a channel and be answered',
  {
    skip: NATIVE_CAPABILITY.transportSkip,
    timeout: CLI_E2E.caseMs,
    todo: '#1249 item 9: after a failed opening the buyer stays on PAYMENT_SESSION_STATUS_UNKNOWN (cc-opening-absent owns the fix)',
  },
  async () => {
    const host = await cliE2eHost();
    try {
      const paid = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
      );
      const buyer = await host.buyer([paid]);
      await buyer.start();
      const failed = await buyer.ask('synthetic question before funding');
      assert.equal(failed.status, 503, JSON.stringify(failed));

      await host.chain.fund(paid.role.facilitator, RESCUE_FEE_PAYER, 0n);
      host.chain.vm.expire();
      const next = await buyer.ask(
        'synthetic question after the failed opening',
      );
      assert.equal(next.status, 200, JSON.stringify(next));
      assert.ok('execution' in next);
      assert.equal(next.execution, 'paid');
      assert.equal(
        (await buyer.pool()).filter((entry) => entry.uncertain).length,
        0,
      );
    } finally {
      await host.close();
    }
  },
);

void test(
  '#1249 item 5: a seller whose fee payer cannot pay a channel rent does not become ready to sell its paid offers',
  {
    skip: NATIVE_CAPABILITY.transportSkip,
    timeout: CLI_E2E.caseMs,
    todo: '#1249 item 5: the seller starts and offers paid channels although its fee payer cannot pay the rent (refuse or warn: owner to confirm)',
  },
  async () => {
    const host = await cliE2eHost();
    try {
      await assert.rejects(
        host.seller(
          CLI_E2E_OFFERS.PAID,
          CLI_E2E_PRICES.LOW,
          FEE_PAYER_STARTS_BUT_CANNOT_PAY_RENT,
        ),
      );
    } finally {
      await host.close();
    }
  },
);
