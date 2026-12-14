import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  desktopLinkHandlers,
  desktopLinkUrl,
} from '@gyblos/desktop/links-host-model';
import { DESKTOP_LINK } from '@gyblos/desktop/links-model';

void test('external links accept only http and https addresses', () => {
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.EXTERNAL, 'https://docs.gyblos.com/en', null),
    'https://docs.gyblos.com/en',
  );
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.EXTERNAL, 'http://127.0.0.1:8080/x', null),
    'http://127.0.0.1:8080/x',
  );
  for (const value of [
    'javascript:alert(1)',
    'data:text/html,<b>x</b>',
    'file:///etc/passwd',
    'mailto:help@example.org',
    '/relative',
    42,
    undefined,
  ])
    assert.equal(desktopLinkUrl(DESKTOP_LINK.EXTERNAL, value, null), null);
});

void test('external links reject credentials in the address, so the opened host is the visible one', () => {
  for (const value of [
    'https://docs.gyblos.com@evil.example/',
    'https://user:secret@docs.gyblos.com/en',
    'http://docs.gyblos.com:x@evil.example/',
  ])
    assert.equal(desktopLinkUrl(DESKTOP_LINK.EXTERNAL, value, null), null);
});

void test('external links reject backslashes, which some URL parsers read as a host separator', () => {
  assert.equal(
    desktopLinkUrl(
      DESKTOP_LINK.EXTERNAL,
      'https://evil.example\\@docs.gyblos.com/',
      null,
    ),
    null,
  );
  assert.equal(
    desktopLinkUrl(DESKTOP_LINK.EXTERNAL, 'https://docs.gyblos.com\\en', null),
    null,
  );
});

void test('external link opening reaches the operating system only for web addresses', async () => {
  const opened: string[] = [];
  const handlers = desktopLinkHandlers({
    accepts: () => true,
    version: () => '0.2.0',
    network: () => SOLANA_NETWORKS.DEVNET,
    open: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    failed: () => assert.fail('open must not fail'),
  });
  const sender = { sender: null, senderFrame: null };
  assert.equal(
    await handlers.open(sender, [
      DESKTOP_LINK.EXTERNAL,
      'https://docs.gyblos.com/en',
    ]),
    true,
  );
  assert.equal(
    await handlers.open(sender, [DESKTOP_LINK.EXTERNAL, 'javascript:alert(1)']),
    false,
  );
  assert.deepEqual(opened, ['https://docs.gyblos.com/en']);
});
