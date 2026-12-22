import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { MONEY_COPY } from '@gyblos/desktop/money-copy';
import { DESKTOP } from '@gyblos/desktop/window-chrome';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { PREVIEW_POOL } from '../../lab/tools/desktop-preview/constants';
import {
  PREVIEW_CHANNEL_CHECK,
  PREVIEW_MONEY_COPY,
  PREVIEW_MONEY_TURN,
  PREVIEW_MONEY_TURNS,
  PREVIEW_SPENT,
} from '../../lab/tools/desktop-preview/money-messages';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { probePreview } from '../../lab/tools/desktop-preview/probe-preview';

const CLEANUP_RETRIES = 10;
const CLEANUP_RETRY_MS = 100;

let root = '';
let dist = '';
let shipped = '';
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-money-messages-'));
  dist = await buildPreview(join(root, 'dist'));
  shipped = join(dist, 'desktop');
  await copyFile(join(dist, 'preview.js'), join(shipped, 'preview.js'));
  const entry = join(shipped, 'index.html');
  const html = await readFile(entry, 'utf8');
  await writeFile(
    entry,
    html.replace(
      '<script type="module"',
      '<script src="./preview.js"></script><script type="module"',
    ),
  );
});
after(async () => {
  if (root)
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_MS,
    });
});

let serial = 0;
async function text(params: Record<string, string>, page = dist) {
  const url = pathToFileURL(join(page, 'index.html'));
  url.search = new URLSearchParams(params).toString();
  const html = await render(
    join(root, 'browser-' + serial++),
    url,
    DESKTOP.MIN_WIDTH,
  );
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

void test('each paid turn with no answer says what is known about the charge', async () => {
  for (const review of Object.values(PREVIEW_MONEY_TURN)) {
    const page = await text({ screen: 'chat', review });
    assert.ok(page.includes(PREVIEW_MONEY_TURNS[review].text), review);
    assert.doesNotMatch(page, /The final charge is unknown/);
  }
});

void test('Billing shows opening deposits as opening money, never as 0.00', async () => {
  const opening = await text({
    screen: 'payments',
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.OPENING,
  });
  assert.match(opening, /1\.50 opening [^.]*Not confirmed yet · 2 channels/);
  assert.match(opening, /2 channels · 1\.50 USDC opening, not confirmed yet/);
  const mixed = await text({
    screen: 'payments',
    [PREVIEW_POOL.QUERY]: PREVIEW_POOL.MIXED,
  });
  assert.match(mixed, /0\.75 [^.]*2 channels · 1\.00 more opening/);
  assert.match(
    mixed,
    /2 channels · 0\.75 USDC held for sellers · 1\.00 opening/,
  );
});

void test('Billing explains an empty wallet and spending it cannot show', async () => {
  assert.ok(
    (await text({ screen: 'payments' })).includes(PREVIEW_MONEY_COPY.noBalance),
  );
  for (const state of [PREVIEW_SPENT.REVIEW, PREVIEW_SPENT.UNREADABLE])
    assert.ok(
      (
        await text({ screen: 'payments', [PREVIEW_SPENT.QUERY]: state })
      ).includes(PREVIEW_MONEY_COPY.spent[state]),
      state,
    );
});

void test('a channel that could not be checked says so in the composer and the seller dialog', async () => {
  assert.ok(
    (
      await text({
        screen: 'chat',
        [PREVIEW_CHANNEL_CHECK.QUERY]: PREVIEW_CHANNEL_CHECK.FAILED,
      })
    ).includes(PREVIEW_MONEY_COPY.channelCheck),
  );
  const dialog = await text({ screen: 'models', channel: 'unknown' });
  assert.ok(dialog.includes(PREVIEW_MONEY_COPY.channelCheckLabel));
  assert.ok(dialog.includes(PREVIEW_MONEY_COPY.channelCheckDetail));
});

void test('the shipped chat shows the approved texts, and a true one until the buyer can tell the other two apart', async () => {
  const { UNCONFIRMED, REPEATED, NOT_PREPARED, MODEL_DOWN, NO_ANSWER } =
    PREVIEW_MONEY_TURN;
  for (const [review, copy, action] of [
    [UNCONFIRMED, MONEY_COPY.unconfirmed, 'Choose another seller'],
    [REPEATED, MONEY_COPY.unconfirmed, 'Choose another seller'],
    [NOT_PREPARED, MONEY_COPY.notPrepared, 'Edit in new chat'],
    [MODEL_DOWN, MONEY_COPY.noAnswer, 'Check channels'],
    [NO_ANSWER, MONEY_COPY.noAnswer, 'Check channels'],
  ] as const) {
    const page = await text({ screen: 'chat', review }, shipped);
    assert.ok(page.includes(copy), review);
    assert.ok(page.includes('Check channels'), review);
    assert.ok(page.includes(action), review);
    assert.doesNotMatch(
      page,
      /The final charge is unknown|No charge was made for this turn|not available for this request/,
    );
  }
});

const probe = () =>
  readFile(
    new URL(
      '../../lab/tools/desktop-preview/check-money-messages.ts',
      import.meta.url,
    ),
    'utf8',
  );

void test('the shipped Billing shows an empty wallet and opening deposits in the approved words', async () => {
  for (const [pool, lines] of [
    [
      PREVIEW_POOL.OPENING,
      [
        MONEY_COPY.noBalance,
        '1.50 opening',
        'Not confirmed yet · 2 channels',
        '2 channels · 1.50 USDC opening, not confirmed yet',
      ],
    ],
    [
      PREVIEW_POOL.MIXED,
      [
        '2 channels · 1.00 more opening',
        '2 channels · 0.75 USDC held for sellers · 1.00 opening',
      ],
    ],
  ] as const) {
    const result = await probePreview({
      root,
      dist: shipped,
      source: await probe(),
      invoke: 'checkBillingText(' + JSON.stringify(lines) + ')',
      params: { screen: 'chat', [PREVIEW_POOL.QUERY]: pool },
      width: DESKTOP.MIN_WIDTH,
    });
    assert.deepEqual(result, { passed: 'billing', error: undefined }, pool);
  }
});

for (const [name, page] of [
  ['preview', () => dist],
  ['shipped app', () => shipped],
] as const)
  void test(
    'Check channels opens the Channels tab in Billing in the ' + name,
    async () => {
      const result = await probePreview({
        root,
        dist: page(),
        source: await probe(),
        invoke: 'checkChannelsAction()',
        params: { screen: 'chat', review: PREVIEW_MONEY_TURN.UNCONFIRMED },
        width: DESKTOP.MIN_WIDTH,
      });
      assert.deepEqual(result, { passed: 'channels', error: undefined });
    },
  );
