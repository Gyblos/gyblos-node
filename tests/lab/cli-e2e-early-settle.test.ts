import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { settlementShares } from '@gyblos/protocol/payment-binding';

import { cliE2eAllLanded } from '../support/cli-e2e-chain-pace';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import {
  cliE2eSellerClaim,
  cliE2eSellerJournal,
} from '../support/cli-e2e-seller-channel';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const QUIET_MS = 500;
const QUIET_CAP_MS = 5_000;
const AFTER_EXPIRY_MS = 60_000;
const TIMED = 'timed ';
const AFTER_ANSWER_READ = 'untimed getAccountInfo';

void test(
  'a seller that settles early is detected after the answer it was paid for, and the buyer sends nothing more on that channel and loses nothing',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const lines = async () =>
        (await buyer.chainLog()).split('\n').filter((line) => line !== '');
      const quiet = async () => {
        const deadline = Date.now() + QUIET_CAP_MS;
        let last = (await lines()).length;
        let since = Date.now();
        while (Date.now() - since < QUIET_MS && Date.now() < deadline) {
          await delay(CLI_E2E.pollMs);
          const now = (await lines()).length;
          if (now !== last) {
            last = now;
            since = Date.now();
          }
        }
        return last;
      };
      const timedSince = async (from: number) =>
        (await lines()).slice(from).filter((line) => line.startsWith(TIMED));

      await buyer.start(['--seller', seller.role.nodeId]);
      for (const [index, content] of ['one', 'two', 'three'].entries()) {
        const reply = await buyer.ask(`synthetic question ${content}`);
        assert.equal(reply.execution, 'paid', JSON.stringify(reply));
        assert.equal(
          reply.payment?.cumulativeAtomic,
          String(CHARGE * BigInt(index + 1)),
        );
      }
      const [opened] = await buyer.pool();
      const channelId = opened?.stored?.snapshot.channelId;
      assert.ok(channelId);
      await quiet();

      const claim = await cliE2eSellerClaim(
        seller.home.environment,
        host.chain.url,
      );
      assert.equal(claim.channelId, channelId);
      assert.deepEqual(claim.accepts, [
        { channelId, totalClaimed: String(3n * CHARGE) },
      ]);
      await cliE2eUntil(
        async () => host.chain.final(claim.transaction) || undefined,
        () => undefined,
        'the early settlement to be final',
      );
      const sent = host.chain.sent().length;
      const generations = seller.generations();

      const beforeInFlight = await quiet();
      const inFlight = await buyer.ask('synthetic question four');
      assert.equal(inFlight.execution, 'paid', JSON.stringify(inFlight));
      assert.equal(inFlight.payment?.approvedAtomic, String(CHARGE));
      assert.equal(inFlight.payment?.cumulativeAtomic, String(4n * CHARGE));
      assert.deepEqual(await timedSince(beforeInFlight), []);
      assert.equal(seller.generations(), generations + 1);
      const served = await cliE2eSellerJournal(seller.home.environment);
      assert.equal(served.channelId, channelId);
      assert.equal(served.cumulativeAtomic, String(4n * CHARGE));

      await cliE2eUntil(
        async () =>
          (await lines()).slice(beforeInFlight).includes(AFTER_ANSWER_READ) ||
          undefined,
        () => buyer.current().finished()?.stderr,
        'the read after the answer',
      );
      const afterAnswer = await quiet();
      const refused = await buyer.ask('synthetic question five');
      assert.equal(refused.status, 429, JSON.stringify(refused));
      assert.equal(refused.error, 'BUYER_ROUTING_BUSY');
      assert.equal(refused.neverSent, true);
      assert.notDeepEqual(await timedSince(afterAnswer), []);
      assert.equal(seller.generations(), generations + 1);
      const untouched = await cliE2eSellerJournal(seller.home.environment);
      assert.equal(untouched.channelId, channelId);
      assert.equal(untouched.cumulativeAtomic, String(4n * CHARGE));
      assert.deepEqual(
        Object.keys(untouched.requests),
        Object.keys(served.requests),
      );
      await cliE2eAllLanded();
      assert.equal(host.chain.sent().length, sent);
      const [retired] = await buyer.pool();
      assert.deepEqual(retired?.stored?.retiredSellerNodeIds, [
        seller.role.nodeId,
      ]);
      assert.equal(retired?.stored?.snapshot.channelId, '');
      assert.equal(retired?.priorSpentAtomic, String(4n * CHARGE));
      assert.equal(retired?.uncertain, false);
      assert.equal(await buyer.balance(), funded - DEPOSIT);

      assert.equal((await buyer.current().stop()).code, 0);
      await host.advance(
        opened!.terms.expiresAt - Date.now() + AFTER_EXPIRY_MS,
      );
      const spent = 4n * CHARGE;
      const settled = await cliE2eUntil(
        async () => {
          const journal = await cliE2eSellerJournal(seller.home.environment);
          return journal.settlement ?? undefined;
        },
        () => seller.current().finished()?.stderr,
        'seller settles the early-settled channel at expiry',
      );
      assert.equal(settled.channelId, channelId);
      assert.equal(settled.chargedAtomic, String(spent));
      assert.equal(settled.refundedAtomic, String(DEPOSIT - spent));
      assert.equal(await buyer.balance(), funded - spent);
      const shares = settlementShares(
        String(spent),
        opened!.terms.protocolFeeBps,
      );
      assert.equal(
        await host.chain.balance(seller.role.payTo!),
        BigInt(shares.sellerAtomic),
      );
      assert.equal(
        await host.chain.balance(opened!.terms.treasury),
        BigInt(shares.feeAtomic),
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
