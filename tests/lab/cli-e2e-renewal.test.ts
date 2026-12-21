import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const SMALL_DEPOSIT = 10_000n;
const CHARGE = 728n;

void test(
  'continue mode: the seller settles an exhausted channel and the buyer opens a replacement in the same request',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      );
      const buyer = await host.buyer([seller], (config) => {
        assert.equal(config.session?.whenExhausted, 'continue');
        config.request.maxAtomic = '9000';
        config.request.priceCeilings = {
          inputAtomicPerMtok: '200000000',
          outputAtomicPerMtok: '400000000',
        };
        config.session = {
          ...config.session,
          depositAtomic: String(SMALL_DEPOSIT),
          renewalBudgetAtomic: '30000',
        };
      });
      const funded = await buyer.balance();
      await buyer.start();
      const cumulative: string[] = [];
      for (let index = 0; index < 2; index++) {
        const reply = await buyer.ask('synthetic question');
        assert.equal(reply.execution, 'paid');
        assert.equal(reply.payment?.approvedAtomic, String(CHARGE));
        assert.equal(reply.payment?.continuation, undefined);
        cumulative.push(reply.payment!.cumulativeAtomic);
      }
      assert.deepEqual(cumulative, ['728', '1456']);
      const [exhausted] = await buyer.pool();
      const oldChannel = exhausted?.stored?.snapshot?.channelId;
      assert.ok(oldChannel);
      const sent = host.chain.sent().length;

      const renewed = await buyer.ask('synthetic question after exhaustion');
      assert.equal(renewed.status, 200);
      assert.equal(renewed.execution, 'paid');
      assert.deepEqual(renewed.payment, {
        verdict: 'approved',
        expectedAtomic: String(CHARGE),
        approvedAtomic: String(CHARGE),
        cumulativeAtomic: String(CHARGE),
        depositAtomic: String(SMALL_DEPOSIT),
        continuation: {
          depositAtomic: String(SMALL_DEPOSIT),
          sellerNodeId: seller.role.nodeId,
        },
      });
      assert.equal(host.chain.sent().length, sent + 2);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.notEqual(pool[0]!.stored?.snapshot?.channelId, oldChannel);
      assert.equal(pool[0]!.stored?.snapshot?.state, 'open');
      const settled = 2n * CHARGE;
      assert.equal(
        await buyer.balance(),
        funded - SMALL_DEPOSIT + (SMALL_DEPOSIT - settled) - SMALL_DEPOSIT,
      );
      const payout =
        (await host.chain.balance(seller.role.payTo!)) +
        (await host.chain.balance(MAINNET_GYBLOS_TREASURY));
      assert.ok(payout > 0n && payout <= settled);

      const after = await buyer.ask('synthetic question on the replacement');
      assert.equal(after.payment?.cumulativeAtomic, String(2n * CHARGE));
      assert.equal(after.payment?.continuation, undefined);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'stop mode: after /settle in gyblos buyer chat the closed channel is not replaced and the next request is refused unsent',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const chat = await buyer.run(
        ['buyer', 'chat'],
        ['synthetic chat question', '/settle', '/exit'],
      );
      assert.equal(chat.code, 0);
      const progressLines = chat.stderr.split('\n').filter(Boolean);
      assert.ok(progressLines.length >= 1, 'a new channel prints its progress');
      for (const line of progressLines)
        assert.match(
          line,
          /^Preparing payment, phase opening, \d+ s elapsed\./,
        );
      assert.match(
        chat.stdout,
        /Approved this question: 0\.000008 USDC; cumulative: 0\.000008 of 1 USDC; settlement pending\./,
      );
      assert.match(
        chat.stdout,
        /Configured RPC reports finalized charge 0\.000008 USDC; refunded 0\.999992 USDC\./,
      );
      const [closed] = await buyer.pool();
      assert.equal(closed?.stored?.snapshot?.state, 'closed');
      assert.equal(closed?.refundedAtomic, '999992');
      assert.equal(await buyer.balance(), funded - 8n);
      const sent = host.chain.sent().length;
      const generations = seller.generations();
      const config = await readFile(buyer.configPath, 'utf8');
      assert.match(config, /when_exhausted = "continue"/);
      await writeFile(
        buyer.configPath,
        config
          .replace('when_exhausted = "continue"', 'when_exhausted = "stop"')
          .replace(/continue_budget_usdc = .*\n/, ''),
      );

      await buyer.start();
      const refused = await buyer.ask('synthetic question after settle');
      assert.deepEqual(refused, {
        status: 400,
        error: 'PAYMENT_SESSION_CLOSED',
        neverSent: true,
      });
      assert.equal(seller.generations(), generations);
      assert.equal(host.chain.sent().length, sent);
      assert.equal(await buyer.balance(), funded - 8n);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
