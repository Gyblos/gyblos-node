import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { chatApprovals, chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eStart } from '../support/cli-e2e-process';
import { cliE2eSellerJournal } from '../support/cli-e2e-seller-channel';
import {
  answered,
  STOP_OPTIONS as OPTIONS,
  PARTIAL,
  prepared,
  READ_MS,
  ROUND_TRIP_MS,
  stream,
  type Buyer,
} from '../support/cli-e2e-stop';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { CONTRACT_TEXT } from '../support/engine-contract';

const ANSWER = CONTRACT_TEXT.join('');
const EXIT_MS = 1000;
const unsigned = (row: unknown) =>
  typeof row === 'object' &&
  row !== null &&
  'accepted' in row &&
  !row.accepted &&
  'bill' in row &&
  !!row.bill;

async function chatting(buyer: Buyer) {
  const chat = cliE2eStart(['buyer', 'chat'], {
    cwd: buyer.home.root,
    env: buyer.env,
    answers: ['stopped'],
  });
  await cliE2eUntil(
    async () => chat.stdout().includes(PARTIAL) || undefined,
    () => chat.finished()?.stderr,
    'the answer to start',
  );
  return chat;
}

void test(
  'a buyer killed during an answer pays nothing for it and is answered on the same channel by the seller that never stopped',
  OPTIONS,
  async () => {
    const { host, engine, seller, buyer, paid } = await prepared();
    try {
      await buyer.start();
      answered(await buyer.ask('before'));
      const start = await paid();
      const sent = host.chain.sent().length;
      engine.stall(true);
      await stream(buyer, 'cut', AbortSignal.timeout(READ_MS)).then(
        ({ rest }) => void rest().catch(() => undefined),
      );
      await buyer.current().stop('SIGKILL');
      engine.stall(false);
      await buyer.start();
      const after = await buyer.ask('after');
      answered(after);
      assert.equal(
        (await paid()) - start,
        BigInt(after.payment!.approvedAtomic),
      );
      assert.equal(seller.current().finished(), undefined);
      assert.equal((await buyer.pool()).length, 1);
      assert.equal(host.chain.sent().length, sent);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer killed during an answer can pay the same seller again after the seller closed the quiet channel',
  OPTIONS,
  async () => {
    const { host, engine, seller, buyer } = await prepared();
    try {
      await buyer.start();
      const before = await buyer.ask('before');
      answered(before);
      engine.stall(true);
      await stream(buyer, 'cut', AbortSignal.timeout(READ_MS)).then(
        ({ rest }) => void rest().catch(() => undefined),
      );
      await buyer.current().stop('SIGKILL');
      engine.stall(false);
      engine.finish();
      const journal = () => cliE2eSellerJournal(seller.home.environment);
      const failure = () => seller.current().finished()?.stderr;
      await cliE2eUntil(
        async () =>
          Object.values((await journal()).requests).some(unsigned) || undefined,
        failure,
        'the seller to bill the answer nobody signed',
      );
      await host.advance(
        BATCH_SESSION_DEFAULTS.idleMs + BATCH_SESSION_DEFAULTS.pollMs,
      );
      const closed = await cliE2eUntil(
        async () => (await journal()).settlement ?? undefined,
        failure,
        'the seller to close the quiet channel',
      );
      assert.equal(closed.chargedAtomic, before.payment!.approvedAtomic);
      await cliE2eListed(host, seller);
      await buyer.start();
      const after = await buyer.ask('after');
      answered(after);
      assert.equal(
        after.payment!.cumulativeAtomic,
        after.payment!.approvedAtomic,
      );
      const [row] = await buyer.pool();
      assert.equal(row?.terms.sellerNodeId, seller.role.nodeId);
      assert.notEqual(row?.stored?.snapshot.channelId, closed.channelId);
    } finally {
      await host.close();
    }
  },
);

void test(
  'Ctrl+C during a chat answer shows that it stopped and what it cost',
  OPTIONS,
  async () => {
    const { host, engine, buyer, paid } = await prepared({}, undefined, true);
    try {
      engine.stall(true);
      const outcome = await (await chatting(buyer)).stop();
      engine.stall(false);
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.match(
        outcome.stdout,
        /Stopped\. You pay for the text you received\./u,
      );
      const [approval] = chatApprovals(outcome.stdout);
      assert.ok(approval);
      assert.ok(BigInt(approval.approvedAtomic) > 0n);
      assert.equal(await paid(), BigInt(approval.cumulativeAtomic));
    } finally {
      await host.close();
    }
  },
);

void test(
  'a second Ctrl+C leaves at once and the next chat is answered on the same channel',
  OPTIONS,
  async () => {
    const { host, engine, buyer } = await prepared(
      { [CLI_E2E_ENV.sellerMessageMs]: String(ROUND_TRIP_MS) },
      undefined,
      true,
    );
    try {
      engine.stall(true);
      const chat = await chatting(buyer);
      chat.child.kill('SIGINT');
      await delay(ROUND_TRIP_MS / 3);
      const pressedAt = performance.now();
      chat.child.kill('SIGINT');
      const outcome = await chat.exited;
      assert.equal(outcome.code, 130, outcome.stderr);
      assert.ok(performance.now() - pressedAt < EXIT_MS);
      engine.stall(false);
      const again = await buyer.run(['buyer', 'chat'], chatQuestions('after'));
      assert.equal(again.code, 0, again.stderr);
      assert.ok(again.stdout.includes(ANSWER), again.stdout + again.stderr);
      assert.equal((await buyer.pool()).length, 1);
    } finally {
      await host.close();
    }
  },
);
