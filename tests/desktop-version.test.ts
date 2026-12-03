// Exercises the version bridge validation and frame scoping with synthetic senders; no Electron process starts.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createDesktopVersion,
  parseDesktopVersion,
} from '@gyblos/desktop/version-model';

void test('desktop version validation accepts bounded release text and rejects other input', () => {
  for (const accepted of ['0.1.0', '0.1.0-beta.15', '1.0.0-rc.1+build'])
    assert.equal(parseDesktopVersion(accepted), accepted);
  for (const rejected of [
    undefined,
    null,
    42,
    {},
    [],
    '',
    '0.1.0\ninjected',
    '0.1.0\tinjected',
    'x'.repeat(129),
  ])
    assert.equal(parseDesktopVersion(rejected), null);
});
void test('desktop version answer reaches only the owning window main frame without arguments', () => {
  const contents = {};
  const frame = {};
  const other = {};
  const reader = createDesktopVersion(
    { contents, mainFrame: () => frame },
    '0.1.0-beta.15',
  );
  assert.equal(
    reader.read({ sender: contents, senderFrame: frame }, []),
    '0.1.0-beta.15',
  );
  for (const event of [
    { sender: other, senderFrame: frame },
    { sender: contents, senderFrame: other },
    { sender: contents },
  ])
    assert.equal(reader.read(event, []), null);
  assert.equal(reader.read({ sender: contents, senderFrame: frame }, ['x']), null);
});
