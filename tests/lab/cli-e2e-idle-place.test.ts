import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { test } from 'node:test';

import { SELLER_DISCOVERY } from '@gyblos/config';
import { PUBLIC_RECORD_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eHost } from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { CLI_E2E_SLOW, cliE2eSlow } from '../support/cli-e2e-slow';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const PLACES = 2;
const MINUTE_MS = 60_000;
const LISTED_THROUGHOUT = {
  [CLI_E2E_ENV.catalogMs]: String(PUBLIC_RECORD_LIMITS.catalogLifetimeMs),
  [CLI_E2E_ENV.publishTickMs]: String(SELLER_DISCOVERY.maxRetryMs),
};
const { charge, deposit } = CLI_E2E_SLOW;

async function fullSeller(usdcAtomic?: bigint) {
  const host = await cliE2eHost(LISTED_THROUGHOUT);
  try {
    const seller = await host.seller();
    await seller.current().stop();
    await appendFile(
      seller.env.GYBLOS_CONFIG!,
      `\n[limits]\nmax_sessions = ${PLACES}\n`,
    );
    await seller.start();
    const quiet = await host.buyer([seller], undefined, { usdcAtomic });
    const other = await host.buyer([seller]);
    const newcomer = await host.buyer([seller]);
    type Buyer = typeof quiet;
    const answered = async (buyer: Buyer, question: string) => {
      const reply = await buyer.ask(question);
      assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
      return reply;
    };
    const pass = async (minutes: number) => {
      for (let left = minutes; left > 0; left -= 4)
        await host.advance(Math.min(left, 4) * MINUTE_MS);
      host.chain.vm.expire();
      const reads = (await seller.chainLog()).length;
      await cliE2eUntil(
        async () =>
          (await seller.chainLog()).length > reads + PLACES || undefined,
        () => seller.current().finished()?.stderr,
        'the seller has read its channels again',
      );
      await cliE2eListed(host, seller);
    };
    return { host, seller, quiet, other, newcomer, answered, pass };
  } catch (error) {
    await host.close();
    throw error;
  }
}

void test(
  'a new buyer waits inside its question for the place of the quietest buyer, who comes back later on a new channel without an error',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const full = await fullSeller(deposit);
    const { host, quiet, other: steady, newcomer, answered, pass } = full;
    try {
      for (const buyer of [quiet, steady, newcomer]) await buyer.start();
      for (const buyer of [quiet, steady])
        await answered(buyer, 'first question');
      const channelOf = async () =>
        (await steady.pool()).at(-1)?.stored?.snapshot.channelId;
      const kept = await channelOf();
      cliE2eSlow(host);
      await pass(11);
      await answered(steady, 'still here');
      await answered(newcomer, 'question of the new buyer');
      assert.equal(await quiet.balance(), deposit - charge);
      assert.equal(await channelOf(), kept);

      await pass(11);
      await answered(steady, 'here again');
      await answered(quiet, 'back after the close');
      assert.equal(await channelOf(), kept);
      assert.equal(await newcomer.balance(), CLI_E2E.buyerTokens - charge);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer that lost a channel it never used, and asks at once, waits inside its question for the next quiet place',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: 2 * CLI_E2E.caseMs },
  async () => {
    const full = await fullSeller();
    const { host, seller, quiet, other, newcomer, answered, pass } = full;
    try {
      await quiet.start(['--seller', seller.role.nodeId, '--prepare']);
      await cliE2eUntil(
        async () => {
          const stored = (await quiet.pool())[0]?.stored;
          return (
            (stored?.snapshot.state === SESSION_STATES.OPEN &&
              !stored.openingPending) ||
            undefined
          );
        },
        () => quiet.current().finished()?.stderr,
        'the channel is prepared',
      );
      await host.advance(MINUTE_MS / 2);
      for (const buyer of [other, newcomer]) await buyer.start();
      await answered(other, 'first question');
      cliE2eSlow(host);
      await pass(11);
      await answered(newcomer, 'question of the new buyer');
      assert.equal(await quiet.balance(), CLI_E2E.buyerTokens);
      await answered(quiet, 'first question, right after the close');
      assert.equal(await other.balance(), CLI_E2E.buyerTokens - charge);
      assert.deepEqual(host.chain.errors(), []);
      assert.deepEqual(host.chain.failures(), []);
    } finally {
      await host.close();
    }
  },
);
