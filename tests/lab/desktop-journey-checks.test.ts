import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { MONEY_COPY } from '@gyblos/desktop/money-copy';

import { withPreviewPage } from '../../lab/tools/desktop-preview/preview-render';
import {
  chargeLedger,
  closeLedger,
  journeyLedger,
  journeyRows,
  rowsMatch,
} from '../support/desktop-journey-billing';
import {
  JOURNEY_COMMANDS,
  JOURNEY_TEXT,
} from '../support/desktop-journey-constants';
import {
  fundingMatches,
  missedScreen,
  unservedEvidence,
} from '../support/desktop-journey-report';
import {
  isBlankBar,
  journeyScreen,
  parseJourneyFunding,
} from '../support/desktop-journey-screen';
import { journeySplit } from '../support/desktop-journey-split';
import { buyerBusyCount } from '../support/desktop-journey-steps';
import {
  command,
  evaluate,
} from '../support/desktop-transcript-scroll-browser';

const table = (rows: string, actionable = true) =>
  `Seller\tModel\tUsed / deposit\tEnds\tState${actionable ? '\tAction' : ''}\n${rows}Returned channels stay here for 24 hours.`;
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

void test('a covered Stop control sends no pointer input until it is reachable', async (context) => {
  const root = await mkdtemp(join(tmpdir(), 'journey-hit-'));
  context.after(() =>
    rm(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  await withPreviewPage(
    root,
    new URL('about:blank'),
    900,
    true,
    async (browser, session) => {
      const read = (query: string) =>
        evaluate<unknown>(browser, session, query);
      await read(
        `document.body.innerHTML = '<button aria-label="Stop response"><span>Stop</span></button><div style="position:fixed;inset:0"></div>'`,
      );
      let checks = 0;
      let clicks = 0;
      const screen = journeyScreen({
        async evaluate(query) {
          if (++checks === 2)
            await read('document.querySelector("div").remove()');
          return read(query);
        },
        async send() {
          assert.ok(checks >= 2, 'The first click would hit the overlay');
          clicks++;
        },
      });
      await screen.click('Stop response');
      assert.equal(clicks, 1);
    },
  );
});

for (const lost of [false, true]) {
  void test(
    lost
      ? 'a missed Stop click fails without repeating the action'
      : 'a moving Stop control receives one trusted click at its new position',
    async (context) => {
      const root = await mkdtemp(join(tmpdir(), 'journey-stop-'));
      context.after(() =>
        rm(root, { recursive: true, force: true, maxRetries: 5 }),
      );
      await withPreviewPage(
        root,
        new URL('about:blank'),
        900,
        true,
        async (browser, session) => {
          const read = (query: string) =>
            evaluate<unknown>(browser, session, query);
          await read(`
            document.body.innerHTML = '<button aria-label="Stop response"><span>Stop</span></button>';
            const button = document.querySelector('button');
            window.received = 0;
            button.addEventListener('pointermove', () => {
              button.style.transform = 'translateY(120px)';
            }, { once: true });
            button.addEventListener('click', e => { if (e.isTrusted) window.received++; });
          `);
          let clicks = 0;
          const screen = journeyScreen({
            evaluate: read,
            async send(input) {
              if (!('x' in input)) assert.fail('Expected pointer input');
              const at = { x: input.x, y: input.y };
              const mouse = (type: string) =>
                command(browser, session, 'Input.dispatchMouseEvent', {
                  ...at,
                  type,
                  button: 'left',
                  clickCount: 1,
                });
              await mouse('mouseMoved');
              if (input.kind !== JOURNEY_COMMANDS.CLICK) return;
              clicks++;
              if (lost) return;
              await mouse('mousePressed');
              await mouse('mouseReleased');
            },
          });
          const options = { exact: true, verify: true };
          const action = screen.click('Stop response', options);
          if (lost) await assert.rejects(action, /did not receive/);
          else await action;
          assert.equal(clicks, 1);
          assert.equal(await read('window.received'), lost ? 0 : 1);
        },
      );
    },
  );
}

void test('the billing journey closes only the actionable row for the exact model without evaluating model text', async () => {
  const model = 'example "model"';
  const queries: string[] = [];
  const screen = journeyScreen({
    async evaluate(query) {
      queries.push(query);
      return [
        [model + '-large', 'Close channel with first'],
        [model, null],
        ['other, ' + model, 'Close channel with second'],
      ];
    },
    async send() {
      assert.fail('The lookup must not click a row');
    },
  });
  assert.equal(await screen.rowAction(model), 'Close channel with second');
  assert.equal(
    await screen.rowAction(model + '-large'),
    'Close channel with first',
  );
  assert.equal(queries.length, 2);
  assert.equal(queries[0], queries[1]);
  assert.ok(!queries[0]?.includes('example'));
});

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

void test('closing the last channel hides the action column but still verifies the exact refund', () => {
  const known = journeyLedger();
  chargeLedger(known, 'first', 8n);
  closeLedger(known, 'first');
  const settled = (row: string) =>
    rowsMatch(journeyRows(table(row, false)), known);
  assert.ok(settled(BACK));
  assert.ok(!settled(BACK.replace('0.999992', '0.999991')));
  assert.ok(!settled(''));
  assert.ok(!settled(BACK + BACK));
});

void test('unreadable buyer evidence cannot certify a clean channel reselection', async () => {
  const read = (counts: Record<string, number>) =>
    buyerBusyCount({ failureCounts: async () => counts });
  assert.equal(await read({}), 0);
  await assert.rejects(read({ 'buyer unreadable': 1 }), /buyer diagnostics/i);
});

void test('an unsent journey reports listing, local phase counts and timing without changing a failed result', async () => {
  const canary = 'fixture-only-detail';
  const network = {
    async listed(model: string) {
      return model === 'first';
    },
    async failureCounts() {
      return { 'buyer prepare declined': 2, 'seller close delayed': 1 };
    },
    split: (from: number) => `from ${from}`,
  };
  const line = await unservedEvidence(network, 'first', 42);
  assert.match(line, /listed=true/);
  assert.match(line, /buyer prepare declined.*2/);
  assert.match(line, /seller close delayed.*1/);
  assert.match(line, /from 42/);
  const fault = async () => {
    throw new Error(canary);
  };
  const missing = await unservedEvidence(
    { ...network, listed: fault, failureCounts: fault },
    'other',
    44,
  );
  assert.match(missing, /listed=unknown/);
  assert.match(missing, /from 44/);
  assert.ok(!missing.includes(canary));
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

void test('a gray place or an unknown amount in the bar is not a figure', () => {
  const bar = (total: string, available: string, held: string) =>
    `Total USDC\n${total}\nAvailable USDC\n${available}\nUSDC in open channels\n${held}`;
  for (const whole of [
    bar('0.99', '0.00', '0.99'),
    bar('0.99', '0.00', '0.99 opening'),
    bar('1.98', '0.00', '0.99 + 0.99 opening'),
    '',
  ])
    assert.equal(isBlankBar(whole), false, whole);
  for (const blank of [
    bar('Unknown', '0.00', 'Unknown'),
    bar('Checking…', '0.99', '0.00'),
    bar('0.99', 'Checking balance…', '0.99'),
    bar('0.99', '0.00', 'Checking…'),
    'Available USDC\n0.00\nUSDC in open channels\n0.99',
  ])
    assert.equal(isBlankBar(blank), true, blank);
});

void test('a channel row that still waits for the chain is told from a settled one', () => {
  const { pending } = JOURNEY_TEXT;
  for (const text of [
    '1.00 USDC in 23 h Opening Check status',
    '0.988226 USDC Ended 1 h ago Returning 0.988221 USDC',
  ])
    assert.match(text, pending);
  for (const text of [BACK, UNUSED])
    assert.doesNotMatch(journeyRows(table(text)).line, pending);
});

void test('the time to the seller is split into the chain and the rest', () => {
  const split = journeySplit(
    { from: 1_000, to: 40_000 },
    [
      { sentAt: 4_000, landedAt: 6_000 },
      { sentAt: 23_000, landedAt: 25_000 },
    ],
    [
      { method: 'getSlot', path: '/app', from: 2_000, to: 2_500 },
      { method: 'getSlot', path: '/app', from: 2_200, to: 2_700 },
      { method: 'getSlot', path: '/', from: 3_000, to: 3_400 },
      { method: 'getSlot', path: '/app', from: 8_000, to: 8_500 },
    ],
  );
  assert.equal(
    split,
    'chain 30.0 s, ours 9.0 s: ours 3.0 s (app 2 reads in 0.7 s, sellers 1 reads in 0.4 s), chain 15.0 s, ours 4.0 s (app 0 reads in 0.0 s, sellers 0 reads in 0.0 s), chain 15.0 s, ours 2.0 s (app 0 reads in 0.0 s, sellers 0 reads in 0.0 s)',
  );
});

void test('money that is opening is read apart, alone or beside an open channel', () => {
  const read = (held: string) => {
    const { held: open, opening } = parseJourneyFunding(
      `USDC in open channels\n${held}`,
    );
    return [open, opening];
  };
  assert.deepEqual(read('1.00'), [1_000_000n, 0n]);
  assert.deepEqual(read('1.00 opening'), [0n, 1_000_000n]);
  assert.deepEqual(read('0.99 + 0.50 opening'), [990_000n, 500_000n]);
  assert.deepEqual(read('Unknown'), [null, 0n]);
});

void test('the deliberate send requires the open balance with nothing still opening', () => {
  const truth = { total: 9_999_992n, available: 9_000_000n, held: 999_992n };
  const read = (held: string) =>
    parseJourneyFunding(
      `Total USDC\n9.999992\nAvailable USDC\n9.00\nUSDC in open channels\n${held}\n9.00 USDC\nGyblos test`,
    );
  assert.ok(fundingMatches(read('0.999992'), truth, truth.held));
  for (const held of ['0.999992 opening', '0.999991 + 0.000001 opening']) {
    const pending = read(held);
    assert.ok(fundingMatches(pending, truth));
    assert.equal(fundingMatches(pending, truth, truth.held), false);
  }
});

void test('the deliberate send rejects an oversized deposit even when the chain agrees', () => {
  const truth = { total: 9_999_992n, available: 8_000_000n, held: 1_999_992n };
  const shown = parseJourneyFunding(
    'Total USDC\n9.999992\nAvailable USDC\n8.00\nUSDC in open channels\n1.999992\n8.00 USDC\nGyblos test',
  );
  assert.ok(fundingMatches(shown, truth));
  assert.equal(fundingMatches(shown, truth, 999_992n), false);
});

void test('a screenshot that fails is named and never stops the step', async () => {
  const failed = await missedScreen('funded', () =>
    Promise.reject(new Error('UnknownVizError')),
  );
  assert.equal(failed, 'no screenshot "funded": Error: UnknownVizError');
  assert.equal(await missedScreen('funded', async () => 'a size'), '');
});
