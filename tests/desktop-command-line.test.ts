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

void test('the switches the app itself uses are accepted', () => {
  for (const allowed of DESKTOP_SWITCHES)
    assert.equal(unexpectedSwitch([allowed]), null);
  assert.equal(unexpectedSwitch(['--smoke']), null);
});

void test('payloads, file arguments and the executable path are not switches', () => {
  assert.equal(unexpectedSwitch([]), null);
  assert.equal(
    unexpectedSwitch(['/opt/Gyblos/gyblos-desktop', '--smoke', '--', 'file']),
    null,
  );
  assert.equal(
    unexpectedSwitch(['/opt/Gyblos/gyblos-desktop', 'file:///tmp/a.html']),
    null,
  );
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
