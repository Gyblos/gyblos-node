import assert from 'node:assert/strict';
import test from 'node:test';

import {
  bugReportUrl,
  desktopLinkHandlers,
  desktopLinkUrl,
} from '@gyblos/desktop/links-host-model';
import { DESKTOP_LINK } from '@gyblos/desktop/links-model';

const NODE = 'ab'.repeat(32);
const WALLET = 'BcCTMCyWh1GHxKTfavFh5tTJ1pRNwtkdiRnXH78MDEb';

void test('the bug report link carries only the template and the app version main reads', () => {
  const url = new URL(bugReportUrl('0.2.0-beta.18') ?? '');
  assert.equal(
    url.origin + url.pathname,
    'https://github.com/Gyblos/gyblos-node/issues/new',
  );
  assert.deepEqual(
    [...url.searchParams],
    [
      ['template', 'bug_report.yml'],
      ['revision', 'Gyblos desktop 0.2.0-beta.18'],
    ],
  );
  assert.equal(
    bugReportUrl('0.2.0'),
    'https://github.com/Gyblos/gyblos-node/issues/new?template=bug_report.yml&revision=Gyblos+desktop+0.2.0',
  );
  assert.equal(bugReportUrl('1.0.0&x=<script>'), null);
});

void test('links are built by main from a closed kind and a validated value only', () => {
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.SELLER, NODE),
    'https://explorer.gyblos.com/sellers/' + NODE,
  );
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.ADDRESS, WALLET),
    'https://explorer.gyblos.com/addresses/' + WALLET,
  );
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.CLOSE_DOCS, undefined),
    'https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel',
  );
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.CHANNELS_DOCS, undefined),
    'https://docs.gyblos.com/en/buyers/desktop-app#channels',
  );
  for (const [kind, value] of [
    [DESKTOP_LINK.SELLER, 'AB'.repeat(32)],
    [DESKTOP_LINK.SELLER, NODE + '/../x'],
    [DESKTOP_LINK.SELLER, 'https://evil.example'],
    [DESKTOP_LINK.ADDRESS, 'not base58 0OIl'],
    [DESKTOP_LINK.ADDRESS, WALLET + '?x=1'],
    [DESKTOP_LINK.CLOSE_DOCS, 'https://evil.example'],
    ['https://evil.example', undefined],
    [7, NODE],
  ] as const)
    assert.equal(desktopLinkUrl(kind, value), null);
});

void test('only the main frame opens a link, and a failed open records a static diagnostic', async () => {
  let accepted = true;
  let fail = false;
  const opened: string[] = [];
  const failed: string[] = [];
  const handlers = desktopLinkHandlers({
    accepts: () => accepted,
    version: () => '0.2.0',
    async open(url) {
      if (fail) throw new Error('private-canary');
      opened.push(url);
    },
    failed: (phase) => failed.push(phase),
  });
  const event = { sender: {}, senderFrame: {} };
  assert.equal(await handlers.open(event, [DESKTOP_LINK.SELLER, NODE]), true);
  assert.equal(await handlers.open(event, [DESKTOP_LINK.SELLER, 'x']), false);
  assert.equal(await handlers.open(event, ['https://evil.example']), false);
  assert.equal(
    await handlers.open(event, [DESKTOP_LINK.CLOSE_DOCS, undefined, 'x']),
    false,
  );
  assert.equal(await handlers.reportBug(event, []), true);
  assert.equal(
    await handlers.reportBug(event, ['https://evil.example']),
    false,
  );
  fail = true;
  assert.equal(await handlers.reportBug(event, []), false);
  accepted = false;
  fail = false;
  assert.equal(await handlers.open(event, [DESKTOP_LINK.SELLER, NODE]), false);
  assert.equal(await handlers.reportBug(event, []), false);
  assert.deepEqual(opened, [
    'https://explorer.gyblos.com/sellers/' + NODE,
    'https://github.com/Gyblos/gyblos-node/issues/new?template=bug_report.yml&revision=Gyblos+desktop+0.2.0',
  ]);
  assert.deepEqual(failed, ['report-bug']);
});
