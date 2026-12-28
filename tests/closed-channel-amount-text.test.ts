import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { CHANNEL_COPY } from '@gyblos/desktop/channel-copy';
import {
  CHANNEL_CLOSE_OUTCOME,
  parseDesktopChannelClose,
} from '@gyblos/desktop/channels-model';
import {
  closedText,
  unknownRefund,
  withdrawnText,
} from '@gyblos/node-app/buyer-channel-close-json';
import { channelListText } from '@gyblos/node-app/buyer-channels-cli';
import { chargeText } from '@gyblos/node-app/buyer-chat-report';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';
import {
  BUYER_SIDECAR,
  parseChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import { SESSION_REFUND_TEXT } from '@gyblos/protocol/payment-session';

const TEXT = SESSION_REFUND_TEXT.NOT_SHOWN;
const GONE = { chargedAtomic: '250000', refundedAtomic: null };
const LOST_TEXT = SESSION_REFUND_TEXT.LOST;
const LOST = { ...GONE, refundLost: true as const };
const KNOWN = { chargedAtomic: '250000', refundedAtomic: '750000' };

void test('a closed channel whose return the chain no longer shows says so in the terminal, the chat and the app', () => {
  const terminal = `Spent: 0.25 USDC\n${TEXT}\n`;
  assert.equal(closedText(GONE), terminal);
  assert.equal(withdrawnText(GONE), terminal);
  assert.equal(unknownRefund('250000'), terminal);
  assert.equal(chargeText(GONE, true), `Spent: 0.25 USDC. ${TEXT}`);
  assert.equal(CHANNEL_COPY.closeDone(null), TEXT);
  assert.equal(CHANNEL_COPY.returnedUnknown, TEXT);
});

void test('a refund that the chain proves lost is never said to be in the wallet', () => {
  const terminal = `Spent: 0.25 USDC\n${LOST_TEXT}\n`;
  assert.equal(closedText(LOST), terminal);
  assert.equal(withdrawnText(LOST), terminal);
  assert.equal(unknownRefund('250000', true), terminal);
  assert.equal(chargeText(LOST, true), `Spent: 0.25 USDC. ${LOST_TEXT}`);
  assert.equal(
    CHANNEL_COPY.closeDone(null, true),
    `Channel closed. ${LOST_TEXT}`,
  );
});

void test('the closing reply carries a lost refund and refuses one that also names an amount', () => {
  const id = 'close-1';
  const channelId = '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';
  const reply = (settlement: object) =>
    parseChannelCloseReply(
      { kind: BUYER_SIDECAR.CHANNEL_CLOSED, id, channelId, settlement },
      id,
    );
  assert.deepEqual(reply(LOST), { channelId, settlement: LOST });
  assert.deepEqual(reply(GONE), { channelId, settlement: GONE });
  assert.equal(reply({ ...KNOWN, refundLost: true }), null);
  assert.equal(reply({ ...GONE, refundLost: false }), null);
  const closed = {
    outcome: CHANNEL_CLOSE_OUTCOME.CLOSED,
    refundedAtomic: null,
  };
  assert.deepEqual(parseDesktopChannelClose({ ...closed, refundLost: true }), {
    ...closed,
    refundLost: true,
  });
});

void test('a return that the chain shows is always given as an amount', () => {
  for (const text of [
    closedText(KNOWN),
    withdrawnText(KNOWN),
    chargeText(KNOWN, true),
    CHANNEL_COPY.closeDone('750000'),
  ]) {
    assert.match(text, /0\.75 USDC/);
    assert.doesNotMatch(text, /no longer shown/);
  }
});

void test('the terminal list keeps unknown for a payment in doubt and says that a closed return is no longer shown', () => {
  const list = (
    state: (typeof BUYER_CHANNEL_STATES)[keyof typeof BUYER_CHANNEL_STATES],
  ) =>
    channelListText([
      {
        sellerNodeId: 'ab'.repeat(32),
        seller: 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb',
        channelId: '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf',
        state,
        usedAtomic: '250000',
        depositAtomic: '1000000',
        depositPending: false,
        refundSettled: false,
        expiresAt: 10_000_000,
        returnsAtomic: null,
        withdrawDelaySeconds: 900,
        legacy: false,
      },
    ]);
  const closed = list(BUYER_CHANNEL_STATES.CLOSED);
  assert.ok(closed.endsWith(`  ${TEXT}\n`), closed);
  assert.match(list(BUYER_CHANNEL_STATES.UNCERTAIN), /  unknown\n$/);
});

for (const page of ['command-line.mdx', 'command-line.es.mdx'])
  void test(`${page} quotes the two sentences about a refund as the product prints them`, async () => {
    const text = await readFile(
      new URL(`../apps/docs/content/docs/buyers/${page}`, import.meta.url),
      'utf8',
    );
    for (const sentence of Object.values(SESSION_REFUND_TEXT))
      assert.ok(text.includes(`\`${sentence}\``), sentence);
  });
