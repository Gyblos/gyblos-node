import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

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
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'gyblos-money-messages-'));
  dist = await buildPreview(join(root, 'dist'));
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
async function text(params: Record<string, string>) {
  const url = pathToFileURL(join(dist, 'index.html'));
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

void test('Check channels opens the Channels tab in Billing', async () => {
  const result = await probePreview({
    root,
    dist,
    source: await readFile(
      new URL(
        '../../lab/tools/desktop-preview/check-money-messages.ts',
        import.meta.url,
      ),
      'utf8',
    ),
    invoke: 'checkChannelsAction()',
    params: { screen: 'chat', review: PREVIEW_MONEY_TURN.UNCONFIRMED },
    width: DESKTOP.MIN_WIDTH,
  });
  assert.deepEqual(result, { passed: 'channels', error: undefined });
});
