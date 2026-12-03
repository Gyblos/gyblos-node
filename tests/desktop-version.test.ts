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
    { contents, mainFrame: () => frame, destroyed: () => false },
    true,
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
  assert.equal(
    reader.read({ sender: contents, senderFrame: frame }, ['x']),
    null,
  );
});
void test('desktop version answers the app version only in a packaged build and never from a destroyed window', () => {
  const contents = {};
  const frame = {};
  const owner = { contents, mainFrame: () => frame, destroyed: () => false };
  const packaged = createDesktopVersion(owner, true, '0.1.0-beta.15');
  assert.equal(
    packaged.read({ sender: contents, senderFrame: frame }, []),
    '0.1.0-beta.15',
  );
  const source = createDesktopVersion(owner, false, '45.5.0');
  assert.equal(source.read({ sender: contents, senderFrame: frame }, []), null);
  const destroyed = createDesktopVersion(
    { contents, mainFrame: () => frame, destroyed: () => true },
    true,
    '0.1.0-beta.15',
  );
  assert.equal(
    destroyed.read({ sender: contents, senderFrame: frame }, []),
    null,
  );
});
