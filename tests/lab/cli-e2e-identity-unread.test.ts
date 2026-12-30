import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import { NEVER_SENT_REASON, neverSentCopy } from '@gyblos/desktop/never-sent';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice } from '../support/cli-e2e-cut-answer';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { policy } from '../support/desktop-stream';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SENTENCE =
  'Gyblos could not verify this seller on the network. Nothing was sent or charged. Try again in a moment.';
const ANSWER = CONTRACT_TEXT.join('');

async function identityHost(start = true) {
  const host = await cliE2eHost();
  const seller = await host.seller(CLI_E2E_OFFERS.PAID);
  const buyer = await host.buyer([seller], cliE2eAnySeller(host), {
    desktopChosenPrices: true,
  });
  if (start) await buyer.start();
  await cliE2eListed(host, seller);
  return { host, seller, buyer };
}
for (const chosen of [true, false])
  void test(
    `one failed identity read does not stop a question ${chosen ? 'to a seller picked by hand' : 'in Auto'}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const { host, seller, buyer } = await identityHost();
      try {
        const before = host.registry.counts().reads;
        host.registry.failNext(1);
        const reply = await buyer.ask(
          'synthetic question',
          chosen ? sellerChoice(seller) : undefined,
        );
        assert.equal(reply.status, 200, JSON.stringify(reply));
        assert.equal(reply.content, ANSWER);
        assert.equal(reply.execution, 'paid');
        assert.ok(host.registry.counts().reads > before + 1);
        assert.deepEqual(host.chain.errors(), []);
      } finally {
        await host.close();
      }
    },
  );

void test(
  'a seller whose identity stays unread gets its own sentence in the API and the app, is never paid, and Auto uses it as soon as the network answers',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const { host, seller, buyer } = await identityHost();
    try {
      const funded = await buyer.balance();
      const generations = seller.generations();
      host.registry.available(false);
      for (const choice of [sellerChoice(seller), undefined]) {
        const { status, error } = await buyer.refusal(
          'synthetic question',
          choice,
        );
        assert.equal(status, 503, JSON.stringify(error));
        assert.equal(error.code, SELLER_SELECTION_CODES.UNVERIFIED);
        assert.equal(error.message, SENTENCE);
        assert.equal(error[BUYER_API.NEVER_SENT_FIELD], true);
        const shown = desktopBuyerFailure(error, policy);
        assert.equal(shown.message, SENTENCE);
        assert.equal(
          neverSentCopy(NEVER_SENT_REASON.SELLER_UNVERIFIED),
          SENTENCE,
        );
      }
      assert.equal(seller.generations(), generations);
      assert.equal(await buyer.balance(), funded);
      assert.deepEqual(await buyer.pool(), []);
      host.registry.available(true);
      const reply = await buyer.ask('synthetic question');
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.equal(reply.content, ANSWER);
      assert.deepEqual(host.chain.errors(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer chat says the seller could not be verified, with and without a chosen seller',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const { host, seller, buyer } = await identityHost(false);
    try {
      host.registry.available(false);
      for (const flags of [[], ['--seller', seller.role.nodeId]]) {
        const chat = await buyer.run(
          ['buyer', 'chat', ...flags],
          chatQuestions('synthetic question'),
        );
        assert.ok(
          chat.stdout.includes(`\n${SENTENCE}\n`),
          chat.stdout + chat.stderr,
        );
      }
      assert.equal(seller.generations(), 0);
      assert.deepEqual(await buyer.pool(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'Auto still answers with a verified seller while another one cannot be verified',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const { host, seller, buyer } = await identityHost();
    try {
      const first = await buyer.ask('synthetic question');
      assert.equal(first.status, 200, JSON.stringify(first));
      const other = await host.seller(CLI_E2E_OFFERS.PAID);
      await cliE2eListed(host, other);
      const generations = other.generations();
      host.registry.available(false);
      const before = host.registry.counts().reads;
      const reply = await buyer.ask('synthetic question');
      assert.equal(reply.status, 200, JSON.stringify(reply));
      assert.ok(host.registry.counts().reads > before);
      assert.equal(other.generations(), generations);
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(
        (await buyer.pool())[0]!.terms.sellerNodeId,
        seller.role.nodeId,
      );
    } finally {
      await host.close();
    }
  },
);
