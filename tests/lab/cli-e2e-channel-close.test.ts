import assert from 'node:assert/strict';
import { test } from 'node:test';

import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../support/cli-e2e-host';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const DEPOSIT = 1_000_000n;
const CHARGE = 8n;
const PREFIX_CHARS = 8;
const EXPIRED_CHECK_MS = '500';
const AFTER_GRACE_MS = 20 * 60 * 1000;
const EXPLAIN =
  "The seller is asked to settle now and your refund arrives right away. If the seller doesn't answer, your wallet closes the channel on chain: the seller has 15 minutes to claim what you already spent, then the rest comes back to your wallet. This needs a small SOL network fee.\n";
const DOCS =
  'Details: https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel\n';

async function openedChannel(host: CliE2eHost) {
  const seller = await host.seller();
  const buyer = await host.buyer([seller]);
  const funded = await buyer.balance();
  await buyer.start(['--seller', seller.role.nodeId]);
  const reply = await buyer.ask('synthetic question that opens a channel');
  assert.equal(reply.execution, 'paid', JSON.stringify(reply));
  assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
  assert.equal((await buyer.current().stop()).code, 0);
  assert.equal(await buyer.balance(), funded - DEPOSIT);
  const prefix = seller.role.nodeId.slice(0, PREFIX_CHARS);
  return { seller, buyer, funded, prefix };
}

void test(
  'gyblos buyer channels close settles the channel with its seller and returns the unspent deposit to the wallet',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { buyer, funded, prefix } = await openedChannel(host);
      const listing = await buyer.run(['buyer', 'channels', '--json']);
      assert.equal(listing.code, 0, listing.stderr);
      const [channelRow] = JSON.parse(listing.stdout).data.channels;
      assert.equal(channelRow.state, 'open');
      assert.equal(channelRow.depositPending, false);
      const closed = await buyer.run(['buyer', 'channels', 'close', prefix]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      assert.equal(
        closed.stdout,
        EXPLAIN +
          `Closed the channel with seller ${prefix}.\nSpent: ${atomicToUsdc(CHARGE)} USDC (paid to the seller)\nReturned to the wallet: ${atomicToUsdc(DEPOSIT - CHARGE)} USDC (final on chain)\n` +
          DOCS,
      );
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'closed');
      assert.equal(row?.refundedAtomic, String(DEPOSIT - CHARGE));
      assert.equal(row?.uncertain, false);
      assert.equal(await buyer.balance(), funded - CHARGE);
      const listed = await buyer.run(['buyer', 'channels', 'close', prefix]);
      assert.equal(listed.code, 0, listed.stderr);
      assert.equal(
        listed.stdout,
        `The channel with seller ${prefix} is already closed; ${atomicToUsdc(DEPOSIT - CHARGE)} USDC returned to the wallet.\n`,
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer channels close falls back to the buyer withdrawal when the seller does not answer, and the running buyer finishes it after the grace',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.expiredCheckMs]: EXPIRED_CHECK_MS,
    });
    try {
      const { seller, buyer, funded, prefix } = await openedChannel(host);
      assert.equal((await seller.current().stop()).code, 0);
      const sent = host.chain.sent().length;
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        prefix,
        '--yes',
      ]);
      assert.equal(closed.code, 2, closed.stdout + closed.stderr);
      const [explained, notice, requested, details, ...rest] =
        closed.stdout.split('\n');
      assert.equal(explained + '\n', EXPLAIN);
      assert.equal(details + '\n', DOCS);
      assert.equal(
        notice,
        `Seller ${prefix} did not answer, so the buyer closes the channel on chain itself, as \`gyblos buyer withdraw\` does.`,
      );
      assert.match(
        requested ?? '',
        /^Close requested on chain\. The seller can still claim what was spent for about \d+ minutes; then the rest of the deposit comes back to the wallet automatically while the buyer runs \(`gyblos buyer start` or the desktop app\)\.$/,
      );
      assert.deepEqual(rest, ['']);
      assert.equal(host.chain.sent().length, sent + 1);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'closing');
      assert.equal(row?.uncertain, false);
      assert.equal(await buyer.balance(), funded - DEPOSIT);

      await host.advance(AFTER_GRACE_MS);
      await buyer.start();
      const returned = await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return entry?.stored?.snapshot.state === 'closed' ? entry : undefined;
        },
        () => buyer.current().finished()?.stderr,
        'requested close finished by the running buyer',
      );
      assert.equal(returned.uncertain, false);
      assert.equal(await buyer.balance(), funded);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'after gyblos buyer channels close settles and returns the deposit, the same seller is paid again on a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const { seller, buyer, funded, prefix } = await openedChannel(host);
      const closed = await buyer.run(['buyer', 'channels', 'close', prefix]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      const [old] = await buyer.pool();
      const oldChannel = old?.stored?.snapshot.channelId;
      assert.ok(oldChannel);
      const sent = host.chain.sent().length;

      await buyer.start(['--seller', seller.role.nodeId]);
      const reply = await buyer.ask('synthetic question after the close');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      assert.equal(reply.payment?.depositAtomic, String(DEPOSIT));
      assert.equal(reply.payment?.cumulativeAtomic, String(CHARGE));
      assert.equal(host.chain.sent().length, sent + 1);
      assert.equal((await buyer.current().stop()).code, 0);

      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'open');
      assert.notEqual(row?.stored?.snapshot.channelId, oldChannel);
      assert.equal(await buyer.balance(), funded - CHARGE - DEPOSIT);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);

void test(
  'gyblos buyer channels close returns the whole deposit of a channel that was prepared and never used',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller]);
      const funded = await buyer.balance();
      const { nodeId } = seller.role;
      await buyer.start(['--seller', nodeId, '--prepare']);
      await cliE2eUntil(
        async () => {
          const [entry] = await buyer.pool();
          return (
            (entry?.requestId === null &&
              entry.stored?.snapshot.state === 'open' &&
              !entry.stored.openingPending) ||
            undefined
          );
        },
        () => buyer.current().finished()?.stderr,
        'the prepared channel',
      );
      assert.equal((await buyer.current().stop()).code, 0);
      assert.equal(await buyer.balance(), funded - DEPOSIT);
      const prefix = nodeId.slice(0, PREFIX_CHARS);
      const closed = await buyer.run(['buyer', 'channels', 'close', prefix]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      const [row] = await buyer.pool();
      assert.equal(row?.stored?.snapshot.state, 'closed');
      assert.equal(row?.refundedAtomic, String(DEPOSIT));
      assert.equal(await buyer.balance(), funded);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
