import assert from 'node:assert/strict';
import test from 'node:test';
import { stripVTControlCharacters as plain } from 'node:util';

import { createUx } from '@gyblos/node-app/cli-ux';

void test('TTY messages pair each status with its symbol and text', () => {
  const ux = createUx({ isTTY: true });
  assert.equal(plain(ux.title('Gyblos Buyer')), '◆ Gyblos Buyer');
  assert.equal(plain(ux.success('Done')), '✓ Done');
  assert.equal(plain(ux.error('Failed')), '✗ Failed');
  assert.equal(plain(ux.warning('Careful')), '⚠ Careful');
  assert.equal(plain(ux.info('Loading')), '◇ Loading');
});

void test('TTY emphasis distinguishes secondary text from bold text and resets both', () => {
  const ux = createUx({ isTTY: true });
  assert.equal(ux.dim('secondary'), '\u001b[2msecondary\u001b[22m');
  assert.equal(ux.bold('important'), '\u001b[1mimportant\u001b[22m');
});

void test('TTY progress and key values preserve order and align the value column', () => {
  const ux = createUx({ isTTY: true });
  assert.equal(plain(ux.step(1, 3, 'Checking setup')), '[1/3] Checking setup');
  const short = plain(ux.keyValue('URL', 'first'));
  const long = plain(ux.keyValue('Base URL', 'next'));
  assert.match(short, /^URL +first$/);
  assert.match(long, /^Base URL +next$/);
  assert.equal(short.indexOf('first'), long.indexOf('next'));
});

void test('TTY boxes pad shorter lines and dividers use the requested width', () => {
  const ux = createUx({ isTTY: true });
  assert.equal(
    plain(ux.box(['Hi', 'World'])),
    ['┌───────┐', '│ Hi    │', '│ World │', '└───────┘'].join('\n'),
  );
  assert.equal(plain(ux.divider(4)), '────');
  assert.match(plain(ux.divider()), /^─+$/);
});

void test('plain output keeps content and layout without terminal decoration', () => {
  const ux = createUx({ isTTY: false });
  assert.equal(ux.title('Gyblos Buyer'), 'Gyblos Buyer');
  assert.equal(ux.success('Done'), 'Done');
  assert.equal(ux.error('Failed'), 'Failed');
  assert.equal(ux.warning('Careful'), 'Careful');
  assert.equal(ux.info('Loading'), 'Loading');
  assert.equal(ux.step(1, 3, 'Checking setup'), '[1/3] Checking setup');
  assert.equal(ux.box(['Hi', 'World']), 'Hi\nWorld');
  assert.equal(ux.divider(), '');
  assert.equal(ux.keyValue('Base URL', 'next'), 'Base URL: next');
  assert.equal(ux.dim('secondary'), 'secondary');
  assert.equal(ux.bold('important'), 'important');
});

void test('JSON suppresses TTY decoration and an unspecified terminal defaults to plain text', () => {
  assert.equal(createUx({ isTTY: true, json: true }).title('Buyer'), 'Buyer');
  assert.equal(createUx().title('Buyer'), 'Buyer');
});
