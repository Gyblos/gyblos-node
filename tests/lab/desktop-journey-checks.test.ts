import assert from 'node:assert/strict';
import test from 'node:test';

import { MONEY_COPY } from '@gyblos/desktop/money-copy';

import {
  chargeLedger,
  closeLedger,
  journeyLedger,
  journeyRows,
  rowsMatch,
} from '../support/desktop-journey-billing';
import { JOURNEY_TEXT } from '../support/desktop-journey-constants';

const table = (rows: string) =>
  `Seller\tModel\tAction\n${rows}Returned channels stay here for 24 hours.`;
const open = (model: string, money: string) =>
  `7bdc…9f1c\t\n${model}\n\t${money} USDC\tin 23 h\tOpen\tClose\n`;
const returned = (model: string, money: string, back: string) =>
  `0332…558b\t\n${model}\n\t${money} USDC\tClosed just now\tReturned\n${back} USDC\t\n`;

function ledger() {
  const known = journeyLedger();
  chargeLedger(known, 'first', 8n);
  closeLedger(known, 'first');
  chargeLedger(known, 'waited', 0n);
  chargeLedger(known, 'interrupted', 0n);
  return known;
}
const BACK = returned('first', '0.000008 / 1.00', '0.999992');
const UNUSED = open('—', '0.00 / 1.00');
const matches = (rows: string) => rowsMatch(journeyRows(table(rows)), ledger());

void test('the channel list matches only the channels, charges and returned money of the run', () => {
  assert.ok(matches(BACK + UNUSED + UNUSED));
  const wrong = {
    'another amount came back':
      BACK.replace('0.999992', '0.10') + UNUSED.repeat(2),
    'the returned channel is missing': UNUSED.repeat(2),
    'one unused channel holds another deposit':
      BACK + UNUSED + open('—', '0.00 / 0.50'),
    'a channel is missing': BACK + UNUSED,
    'a channel is still opening':
      BACK + UNUSED + UNUSED.replace('\tOpen\t', '\tOpening\t'),
    'no channel is shown': '',
  };
  for (const [name, rows] of Object.entries(wrong))
    assert.equal(matches(rows), false, name);
});

void test('a refusal counts only when the text says that nothing was charged', () => {
  const { refused } = JOURNEY_TEXT;
  for (const text of [
    'The seller declined this question before charging you.',
    MONEY_COPY.unserved,
  ])
    assert.match(text, refused);
  for (const text of [
    'Hello world.',
    'Connecting…',
    "We couldn't confirm your channel with this seller.",
    "No answer arrived. We don't know yet if it was charged.",
    MONEY_COPY.cutUncharged,
  ])
    assert.doesNotMatch(text, refused);
});
