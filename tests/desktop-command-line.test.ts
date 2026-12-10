import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESKTOP_SWITCHES,
  refusalMessage,
  unexpectedSwitch,
} from '@gyblos/desktop/command-line';

void test('an unexpected debugging switch is refused', () => {
  assert.equal(
    unexpectedSwitch(['--remote-debugging-port=9222']),
    '--remote-debugging-port=9222',
  );
  assert.equal(
    unexpectedSwitch(['--inspect=0.0.0.0:9229']),
    '--inspect=0.0.0.0:9229',
  );
  assert.equal(unexpectedSwitch(['--inspect-brk']), '--inspect-brk');
});

void test('Chromium single-hyphen switch aliases are refused too', () => {
  assert.equal(
    unexpectedSwitch(['-remote-debugging-port=9333']),
    '-remote-debugging-port=9333',
  );
  assert.equal(unexpectedSwitch(['-inspect=9334']), '-inspect=9334');
  assert.equal(
    unexpectedSwitch(['-allow-file-access-from-files']),
    '-allow-file-access-from-files',
  );
});

void test('the switches the app itself uses are accepted', () => {
  for (const allowed of DESKTOP_SWITCHES)
    assert.equal(unexpectedSwitch([allowed]), null);
  assert.equal(unexpectedSwitch(['--smoke']), null);
});

void test('the macOS process serial number is accepted so Finder can open the app', () => {
  assert.equal(unexpectedSwitch(['-psn_0_12345']), null);
  assert.equal(unexpectedSwitch(['-psn_123456789']), null);
});

void test('bare separators and positional arguments are accepted, since the launcher passes file URLs', () => {
  assert.equal(unexpectedSwitch([]), null);
  assert.equal(
    unexpectedSwitch(['/opt/Gyblos/gyblos-desktop', '--smoke', '--', 'file']),
    null,
  );
  assert.equal(
    unexpectedSwitch(['/opt/Gyblos/gyblos-desktop', 'file:///tmp/a.html']),
    null,
  );
  assert.equal(unexpectedSwitch(['/opt/Gyblos/gyblos-desktop', '-']), null);
});

void test('the refusal names the switch, what it accepts, and never echoes control characters', () => {
  assert.equal(
    refusalMessage('--remote-debugging-port=9222'),
    'Gyblos refuses the command-line switch "--remote-debugging-port=9222". This build accepts only --smoke.',
  );
  const message = refusalMessage(`--bad\u001b[0m\n${'x'.repeat(200)}`);
  assert.doesNotMatch(message, /[\u001b\n]/);
  assert.ok(message.length < 200);
});
