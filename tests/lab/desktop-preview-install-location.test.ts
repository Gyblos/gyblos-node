import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INSTALL_ACTION,
  PREVIEW_INSTALL,
} from '../../lab/tools/desktop-preview/constants';
import {
  applicationsPromptAction,
  applicationsPromptCopy,
  installSource,
  parseInstalledCopy,
  parseInstallSource,
} from '../../lab/tools/desktop-preview/install-location';

const { SOURCE, INSTALLED } = PREVIEW_INSTALL;
const DOCK_NOTE =
  'If Gyblos is pinned to the Dock, drag the copy in Applications onto the Dock and remove the old pin.';

void test('the install location parameters and actions are named constants', () => {
  assert.deepEqual(PREVIEW_INSTALL, {
    SOURCE_QUERY: 'source',
    INSTALLED_QUERY: 'installed',
    SOURCE: {
      APPLICATIONS: 'applications',
      DISK_IMAGE: 'disk-image',
      TRANSLOCATED: 'translocated',
      OTHER: 'other',
    },
    INSTALLED: {
      NONE: 'none',
      OLDER: 'older',
      CURRENT: 'current',
      RUNNING: 'running',
      RUNNING_OLDER: 'running-older',
    },
  });
  assert.deepEqual(INSTALL_ACTION, {
    NONE: 'none',
    MOVE: 'move',
    OPEN_INSTALLED: 'open-installed',
    QUIT_OLDER_FIRST: 'quit-older-first',
  });
});

void test('a launched copy is classified by where macOS runs it', () => {
  assert.equal(installSource('/Applications/Gyblos.app'), SOURCE.APPLICATIONS);
  assert.equal(installSource('/Volumes/Gyblos/Gyblos.app'), SOURCE.DISK_IMAGE);
  assert.equal(
    installSource(
      '/private/var/folders/q1/T/AppTranslocation/8F2C/d/Gyblos.app',
    ),
    SOURCE.TRANSLOCATED,
  );
  assert.equal(
    installSource('/Users/example/Downloads/Gyblos.app'),
    SOURCE.OTHER,
  );
  assert.equal(
    installSource('/Users/example/Applications/Gyblos.app'),
    SOURCE.OTHER,
  );
});

void test('unknown query values fall back to the default source and installed state', () => {
  assert.equal(parseInstallSource(null), SOURCE.OTHER);
  assert.equal(parseInstallSource('bogus'), SOURCE.OTHER);
  assert.equal(parseInstallSource(SOURCE.DISK_IMAGE), SOURCE.DISK_IMAGE);
  assert.equal(parseInstalledCopy(null), INSTALLED.NONE);
  assert.equal(parseInstalledCopy('bogus'), INSTALLED.NONE);
  assert.equal(parseInstalledCopy(INSTALLED.CURRENT), INSTALLED.CURRENT);
});

void test('a copy launched from outside Applications moves only when Applications has no copy or an older one', () => {
  for (const source of [SOURCE.DISK_IMAGE, SOURCE.TRANSLOCATED, SOURCE.OTHER]) {
    assert.equal(
      applicationsPromptAction(source, INSTALLED.NONE),
      INSTALL_ACTION.MOVE,
    );
    assert.equal(
      applicationsPromptAction(source, INSTALLED.OLDER),
      INSTALL_ACTION.MOVE,
    );
    assert.equal(
      applicationsPromptAction(source, INSTALLED.CURRENT),
      INSTALL_ACTION.OPEN_INSTALLED,
    );
    assert.equal(
      applicationsPromptAction(source, INSTALLED.RUNNING),
      INSTALL_ACTION.OPEN_INSTALLED,
    );
  }
});

void test('an older copy that is running is never replaced: the user quits it first', () => {
  for (const source of [SOURCE.DISK_IMAGE, SOURCE.TRANSLOCATED, SOURCE.OTHER]) {
    assert.equal(
      applicationsPromptAction(source, INSTALLED.RUNNING_OLDER),
      INSTALL_ACTION.QUIT_OLDER_FIRST,
    );
  }
  assert.equal(parseInstalledCopy('running-older'), INSTALLED.RUNNING_OLDER);
  const copy = applicationsPromptCopy(
    SOURCE.DISK_IMAGE,
    INSTALLED.RUNNING_OLDER,
  );
  assert.ok(copy);
  assert.equal(copy.title, 'Quit the older Gyblos first');
  assert.equal(copy.confirm, 'Got it');
  assert.match(copy.description, /older version and it is running/);
  assert.match(copy.description, /Quit it, then open this copy again/);
  assert.doesNotMatch(copy.description, /Trash|Switch to its window|Open the/);
});

void test('a copy already in Applications never prompts', () => {
  for (const installed of Object.values(INSTALLED))
    assert.equal(
      applicationsPromptAction(SOURCE.APPLICATIONS, installed),
      INSTALL_ACTION.NONE,
    );
  assert.equal(
    applicationsPromptCopy(SOURCE.APPLICATIONS, INSTALLED.NONE),
    null,
  );
});

void test('the default move copy says the app runs outside Applications and names the Dock pin', () => {
  const copy = applicationsPromptCopy(SOURCE.OTHER, INSTALLED.NONE);
  assert.ok(copy);
  assert.equal(copy.title, 'Move Gyblos to Applications?');
  assert.equal(copy.confirm, 'Move to Applications');
  assert.ok(
    copy.description.startsWith(
      'Gyblos is running from outside Applications. Moving it to Applications keeps it in the standard place.',
    ),
  );
  assert.ok(copy.description.endsWith(DOCK_NOTE));
});

void test('a disk-image or translocated launch moves its copy and says so', () => {
  const disk = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.NONE);
  const translocated = applicationsPromptCopy(
    SOURCE.TRANSLOCATED,
    INSTALLED.NONE,
  );
  assert.ok(disk && translocated);
  assert.equal(disk.title, 'Move Gyblos to Applications?');
  assert.match(disk.description, /its disk image/);
  assert.match(translocated.description, /temporary copy of a downloaded app/);
  assert.notEqual(disk.description, translocated.description);
});

void test('the move copy promises a reopen only as the outcome of a successful move', () => {
  for (const source of [SOURCE.DISK_IMAGE, SOURCE.TRANSLOCATED]) {
    const copy = applicationsPromptCopy(source, INSTALLED.NONE);
    assert.ok(copy);
    assert.match(
      copy.description,
      /Moving it to Applications copies it there\. If the move works, Gyblos reopens from Applications\./,
    );
    assert.doesNotMatch(copy.description, /opens that copy/);
  }
});

void test('an older copy in Applications is replaced and the copy says it goes to the Trash', () => {
  const copy = applicationsPromptCopy(SOURCE.TRANSLOCATED, INSTALLED.OLDER);
  assert.ok(copy);
  assert.equal(copy.title, 'Move Gyblos to Applications?');
  assert.match(
    copy.description,
    /If the move works, the older copy in Applications goes to the Trash\./,
  );
  assert.doesNotMatch(copy.description, / The older copy in Applications/);
});

void test('a current or running copy in Applications is opened instead of moved over', () => {
  const current = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.CURRENT);
  const running = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.RUNNING);
  assert.ok(current && running);
  assert.equal(current.title, 'Gyblos is already in Applications');
  assert.equal(current.confirm, 'Open Applications copy');
  assert.match(current.description, /same version or newer/);
  assert.equal(running.title, 'Gyblos is already open from Applications');
  assert.equal(running.confirm, 'Open Applications copy');
  assert.match(running.description, /Switch to its window/);
  for (const copy of [current, running])
    assert.ok(copy.description.endsWith(DOCK_NOTE));
});
