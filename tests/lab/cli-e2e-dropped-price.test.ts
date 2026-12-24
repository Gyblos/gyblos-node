import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  chatAnswerCount,
  chatApprovals,
  questionRequests,
} from '../support/cli-e2e-chat';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import {
  readControlCuts,
  writeControlCuts,
} from '../support/cli-e2e-control-cuts';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eAnySeller, cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eChat } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { CONTROL_CUTS } from '../support/control-cut-endpoint';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CHARGE = 8;
const CASE = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

async function cutHost(
  work: (host: CliE2eHost, cuts: string) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-cli-e2e-cuts-'));
  const cuts = join(directory, 'cuts.json');
  const host = await cliE2eHost({ [CLI_E2E_ENV.controlCuts]: cuts });
  try {
    await work(host, cuts);
  } finally {
    await host.close();
    await rm(directory, { recursive: true, force: true });
  }
}

void test(
  'gyblos buyer chat keeps answering when the price connection drops at any step, with one deposit and one charge per question',
  CASE,
  () =>
    cutHost(async (host, cuts) => {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const sentBefore = host.chain.sent().length;
      const chat = cliE2eChat(buyer);
      const steps = [
        CONTROL_CUTS.OPENED,
        CONTROL_CUTS.SENDING,
        CONTROL_CUTS.ANSWERING,
        CONTROL_CUTS.HALFWAY,
      ];
      try {
        for (const [index, step] of steps.entries()) {
          await cliE2eUntil(
            chat.prompted,
            () => chat.finished()?.stderr,
            'the chat to ask for a question',
          );
          writeControlCuts(cuts, [step]);
          chat.say(`synthetic question ${index}`);
          await cliE2eUntil(
            async () =>
              chatApprovals(chat.stdout()).length > index ? true : undefined,
            () => chat.finished()?.stderr,
            `the answer after the connection dropped while ${step}`,
          );
          assert.deepEqual(readControlCuts(cuts), [], step);
          assert.equal(
            questionRequests(seller.engine.seen, `synthetic question ${index}`),
            1,
          );
        }
        assert.equal(chatAnswerCount(chat.stdout()), steps.length);
        assert.deepEqual(
          chatApprovals(chat.stdout()),
          steps.map((_step, index) => ({
            approvedAtomic: String(CHARGE),
            cumulativeAtomic: String(CHARGE * (index + 1)),
            depositAtomic: String(DEPOSIT),
          })),
        );
      } finally {
        await chat.stop();
      }
      assert.equal(host.chain.sent().length, sentBefore + 1);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(pool[0]!.uncertain, false);
      assert.deepEqual(host.chain.errors(), []);
    }),
);

void test(
  'the only seller of the public list answers after one drop, and after two in one question it is asked again and paid once',
  CASE,
  () =>
    cutHost(async (host, cuts) => {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller], cliE2eAnySeller(host));
      await cliE2eListed(host, seller);
      await buyer.start();
      writeControlCuts(cuts, [CONTROL_CUTS.ANSWERING]);
      const answered = await buyer.ask('synthetic question after one drop');
      assert.equal(answered.execution, 'paid', JSON.stringify(answered.error));
      assert.equal(answered.payment?.cumulativeAtomic, String(CHARGE));
      assert.deepEqual(readControlCuts(cuts), []);

      const sent = host.chain.sent().length;
      const generations = seller.generations();
      writeControlCuts(cuts, [CONTROL_CUTS.ANSWERING, CONTROL_CUTS.HALFWAY]);
      const retried = await buyer.ask('synthetic question after two drops');
      assert.equal(retried.execution, 'paid', JSON.stringify(retried.error));
      assert.deepEqual(readControlCuts(cuts), []);
      assert.equal(seller.generations(), generations + 1);
      assert.equal(host.chain.sent().length, sent);
      const pool = await buyer.pool();
      assert.equal(pool.length, 1);
      assert.equal(
        pool[0]!.stored?.snapshot?.cumulativeAtomic,
        String(CHARGE * 2),
      );
    }),
);
