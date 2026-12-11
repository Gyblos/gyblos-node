import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { cliE2eSendGate } from '../support/cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const EXPIRED_CHECK_MS = '500';
type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;
type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

async function twoSellers(host: CliE2eHost) {
  const first = await host.seller();
  const second = await host.seller();
  const buyer = await host.buyer([first, second]);
  return { first, second, buyer };
}

async function publish(host: CliE2eHost, seller: Seller) {
  const writes = host.index.counts().writes;
  await seller.start();
  await cliE2eUntil(
    async () => (host.index.counts().writes >= writes + 2 ? true : undefined),
    () => seller.current().finished()?.stderr,
    'seller publication',
  );
}

async function row(buyer: Buyer, seller: Seller) {
  return (await buyer.pool()).find(
    (entry) => entry.terms.sellerNodeId === seller.role.nodeId,
  );
}

async function expiredFirstChannel(host: CliE2eHost) {
  const { first, second, buyer } = await twoSellers(host);
  const funded = await buyer.balance();
  await buyer.start(['--seller', first.role.nodeId]);
  const opened = await buyer.ask('synthetic question for the first seller');
  assert.equal(opened.execution, 'paid');
  assert.equal(opened.payment?.cumulativeAtomic, String(CHARGE));
  assert.equal((await buyer.current().stop()).code, 0);
  const channel = await row(buyer, first);
  assert.ok(channel?.stored);
  for (const seller of [first, second])
    assert.equal((await seller.current().stop()).code, 0);
  await host.advance(channel.terms.expiresAt + 1000 - Date.now());
  await publish(host, second);

  await buyer.start(['--seller', second.role.nodeId]);
  const reply = await buyer.ask('synthetic question for the second seller');
  assert.equal(reply.execution, 'paid');
  assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
  assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
  const expired = await row(buyer, first);
  assert.equal(expired?.stored?.snapshot.state, 'open');
  assert.equal(
    expired.stored.snapshot.channelId,
    channel.stored.snapshot.channelId,
  );
  assert.equal(expired.refundedAtomic, '0');
  assert.equal(expired.uncertain, false);
  return { first, second, buyer, funded, channel };
}

async function refunded(buyer: Buyer, seller: Seller) {
  return cliE2eUntil(
    async () => {
      const entry = await row(buyer, seller);
      return entry?.stored?.snapshot.state === 'closed' &&
        entry.refundedAtomic !== '0'
        ? entry
        : undefined;
    },
    () => buyer.current().finished()?.stderr,
    'expired channel refund',
  );
}

void test(
  'an expired channel does not block another seller, and the refund of its seller close returns to the wallet',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: EXPIRED_CHECK_MS,
    });
    try {
      const { first, buyer, funded, channel } = await expiredFirstChannel(host);
      const sent = host.chain.sent().length;
      await publish(host, first);
      const closed = await refunded(buyer, first);
      assert.equal(
        closed.stored?.snapshot.channelId,
        channel.stored?.snapshot.channelId,
      );
      assert.equal(closed.refundedAtomic, String(DEPOSIT - CHARGE));
      assert.equal(closed.uncertain, false);
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal(await buyer.balance(), funded - CHARGE - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'continue mode: a seller whose expired channel was returned is used again and opens a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: EXPIRED_CHECK_MS,
    });
    try {
      const { first, buyer, funded, channel } = await expiredFirstChannel(host);
      assert.match(buyer.configText, /when_exhausted = "continue"/);
      await publish(host, first);
      await refunded(buyer, first);
      assert.equal((await buyer.current().stop()).code, 0);
      const sent = host.chain.sent().length;

      await buyer.start(['--seller', first.role.nodeId]);
      const reply = await buyer.ask(
        'synthetic question for the returning seller',
      );
      assert.equal(reply.execution, 'paid');
      assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
      const returned = await row(buyer, first);
      assert.equal(returned?.stored?.snapshot.state, 'open');
      assert.notEqual(
        returned.stored.snapshot.channelId,
        channel.stored?.snapshot.channelId,
      );
      assert.equal((await buyer.pool()).length, 2);
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal(await buyer.balance(), funded - CHARGE - DEPOSIT - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'an expired channel its seller leaves open is withdrawn by the running buyer and the refund returns to the wallet',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: EXPIRED_CHECK_MS,
    });
    try {
      const { first, buyer, funded, channel } = await expiredFirstChannel(host);
      const sent = host.chain.sent().length;
      await host.advance(BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
      await cliE2eUntil(
        async () =>
          (await row(buyer, first))?.stored?.snapshot.state === 'closing' &&
          host.chain.sent().length === sent + 1
            ? true
            : undefined,
        () => buyer.current().finished()?.stderr,
        'buyer close request',
      );
      await host.advance((channel.terms.withdrawDelaySeconds + 10) * 1000);
      const closed = await refunded(buyer, first);
      assert.equal(closed.refundedAtomic, String(DEPOSIT));
      assert.equal(closed.uncertain, false);
      assert.equal(host.chain.sent().length, sent + 2);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'a buyer killed while its forced close of an expired channel lands resumes the withdrawal after restart without a second close',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: EXPIRED_CHECK_MS,
    });
    try {
      const { first, second, buyer, funded, channel } =
        await expiredFirstChannel(host);
      const sent = host.chain.sent().length;
      const gate = cliE2eSendGate();
      host.chain.beforeSend(gate.hook);
      await host.advance(BATCH_SESSION_DEFAULTS.expiredWithdrawAfterMs);
      await gate.arrived;
      assert.equal((await buyer.current().stop('SIGKILL')).signal, 'SIGKILL');
      gate.release();
      await cliE2eUntil(
        async () => (host.chain.sent().length === sent + 1 ? true : undefined),
        () => undefined,
        'close request landed',
      );
      await host.advance((channel.terms.withdrawDelaySeconds + 10) * 1000);

      await buyer.start(['--seller', second.role.nodeId]);
      const closed = await refunded(buyer, first);
      assert.equal(closed.refundedAtomic, String(DEPOSIT));
      assert.equal(closed.uncertain, false);
      assert.equal(host.chain.sent().length, sent + 2);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      assert.deepEqual(host.chain.errors(), []);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
