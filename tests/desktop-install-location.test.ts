import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { INSTALL_LOCATION } from '@gyblos/desktop/constants';
import {
  applicationsPromptAction,
  applicationsPromptCopy,
  compareVersions,
  INSTALL_LOCATION_COPY,
  installedCopyState,
  installFailureCopy,
  installLocationPrompt,
  installSource,
  parseInstallPrompt,
  parseInstallRun,
  runInstallLocation,
  runsApplicationsCopy,
  type InstallLocationDeps,
} from '@gyblos/desktop/install-location';

import { DESKTOP_PACKAGE } from '../apps/desktop/scripts/constants';

const { SOURCE, INSTALLED, ACTION: INSTALL_ACTION } = INSTALL_LOCATION;

const own = { bundleId: 'org.gyblos.desktop', version: '0.1.0-beta.17' };
const sameBundle = (version: string | null, running = false) => ({
  bundleId: 'org.gyblos.desktop',
  version,
  running,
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

void test('versions compare by number and by beta order, and unreadable text is refused', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.ok((compareVersions('0.1.0-beta.16', '0.1.0-beta.17') ?? 0) < 0);
  assert.ok((compareVersions('0.1.0-beta.17', '0.1.0') ?? 0) < 0);
  assert.ok((compareVersions('0.2.0', '0.1.9') ?? 0) > 0);
  assert.equal(compareVersions('later', '0.1.0'), null);
  assert.equal(compareVersions('0.1', '0.1.0'), null);
});

void test('the state of the copy in Applications is fail-closed for an unknown bundle or version', () => {
  assert.equal(installedCopyState(null, own), INSTALLED.NONE);
  assert.equal(
    installedCopyState(sameBundle('0.1.0-beta.16'), own),
    INSTALLED.OLDER,
  );
  assert.equal(
    installedCopyState(sameBundle('0.1.0-beta.16', true), own),
    INSTALLED.RUNNING_OLDER,
  );
  assert.equal(
    installedCopyState(sameBundle('0.1.0-beta.17'), own),
    INSTALLED.CURRENT,
  );
  assert.equal(
    installedCopyState(sameBundle('0.2.0', true), own),
    INSTALLED.RUNNING,
  );
  assert.equal(installedCopyState(sameBundle(null), own), null);
  assert.equal(
    installedCopyState(
      { bundleId: 'com.other.app', version: '9.9.9', running: false },
      own,
    ),
    null,
  );
});

void test('a copy launched from outside Applications moves only when Applications has no copy or an older one that is not running', () => {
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
    assert.equal(
      applicationsPromptAction(source, INSTALLED.RUNNING_OLDER),
      INSTALL_ACTION.QUIT_OLDER_FIRST,
    );
  }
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

void test('the move copy says what happens and keeps the Dock note', () => {
  const copy = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.NONE);
  assert.ok(copy);
  assert.equal(copy.title, 'Move Gyblos to Applications?');
  assert.equal(copy.confirm, 'Move to Applications');
  assert.match(copy.description, /disk image/);
  assert.match(
    copy.description,
    /If the move works, Gyblos reopens from Applications\./,
  );
  assert.match(copy.description, /drag the copy in Applications onto the Dock/);
  assert.doesNotMatch(copy.description, /Trash/);
  const older = applicationsPromptCopy(SOURCE.TRANSLOCATED, INSTALLED.OLDER);
  assert.ok(older);
  assert.match(
    older.description,
    /the older copy in Applications goes to the Trash/,
  );
});

void test('the current, running and older-running copies never move over the Applications copy', () => {
  const current = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.CURRENT);
  const running = applicationsPromptCopy(SOURCE.DISK_IMAGE, INSTALLED.RUNNING);
  const olderRunning = applicationsPromptCopy(
    SOURCE.DISK_IMAGE,
    INSTALLED.RUNNING_OLDER,
  );
  assert.ok(current && running && olderRunning);
  assert.equal(current.title, 'Gyblos is already in Applications');
  assert.equal(current.confirm, 'Open Applications copy');
  assert.equal(running.title, 'Gyblos is already open from Applications');
  assert.equal(olderRunning.title, 'Quit the older Gyblos first');
  assert.equal(olderRunning.confirm, 'Got it');
  assert.match(olderRunning.description, /Quit it, then open this copy again/);
  assert.doesNotMatch(
    olderRunning.description,
    /Trash|Switch to its window|Open the/,
  );
});

void test('a failed step shows the copy for what failed, and a move failure never reads as an open failure', () => {
  assert.equal(
    installFailureCopy(INSTALL_ACTION.OPEN_INSTALLED),
    INSTALL_LOCATION_COPY.OPEN_FAILED,
  );
  for (const action of [INSTALL_ACTION.MOVE, INSTALL_ACTION.QUIT_OLDER_FIRST]) {
    assert.equal(installFailureCopy(action), INSTALL_LOCATION_COPY.MOVE_FAILED);
  }
});

void test('the renderer accepts only a prompt or run action the host defines', () => {
  const prompt = {
    title: 'Move Gyblos to Applications?',
    description: 'Gyblos is running from its disk image.',
    confirm: 'Move to Applications',
    action: INSTALL_ACTION.MOVE,
  };
  assert.deepEqual(parseInstallPrompt(prompt), prompt);
  assert.equal(
    parseInstallPrompt({ ...prompt, action: 'delete-everything' }),
    null,
  );
  assert.equal(parseInstallPrompt({ ...prompt, title: 42 }), null);
  assert.equal(parseInstallPrompt(null), null);
  assert.equal(
    parseInstallRun(INSTALL_ACTION.OPEN_INSTALLED),
    INSTALL_ACTION.OPEN_INSTALLED,
  );
  assert.equal(parseInstallRun('rm -rf /'), null);
});

function fakeDeps(overrides: Partial<InstallLocationDeps> = {}): {
  deps: InstallLocationDeps;
  calls: string[];
} {
  const calls: string[] = [];
  const deps: InstallLocationDeps = {
    bundlePath: () => '/Volumes/Gyblos/Gyblos.app',
    applicationsCopy: async () => null,
    ownIdentity: async () => own,
    moveToApplications: (handler) => {
      calls.push(
        'move:' +
          String(handler('exists')) +
          '/' +
          String(handler('existsAndRunning')),
      );
      return true;
    },
    openApplications: async () => {
      calls.push('open');
      return true;
    },
    report: () => undefined,
    ...overrides,
  };
  return { deps, calls };
}

void test('the service offers a move for a disk-image launch with no copy in Applications', async () => {
  const { deps } = fakeDeps();
  const prompt = await installLocationPrompt(deps);
  assert.ok(prompt);
  assert.equal(prompt.action, INSTALL_ACTION.MOVE);
  assert.equal(prompt.title, 'Move Gyblos to Applications?');
});

void test('the service shows no prompt when not packaged, launched from Applications, or when the copy cannot be read', async () => {
  assert.equal(
    await installLocationPrompt(fakeDeps({ bundlePath: () => null }).deps),
    null,
  );
  assert.equal(
    await installLocationPrompt(
      fakeDeps({ bundlePath: () => '/Applications/Gyblos.app' }).deps,
    ),
    null,
  );
  assert.equal(
    await installLocationPrompt(
      fakeDeps({ applicationsCopy: async () => sameBundle(null) }).deps,
    ),
    null,
  );
});

void test('a move runs only when the host still sees the same action, and refuses a running copy', async () => {
  const { deps, calls } = fakeDeps();
  assert.equal(await runInstallLocation(deps, INSTALL_ACTION.MOVE), true);
  assert.deepEqual(calls, ['move:true/false']);
  assert.equal(
    await runInstallLocation(deps, INSTALL_ACTION.OPEN_INSTALLED),
    false,
  );
});

void test('opening the Applications copy and the quit-first state are the only other actions', async () => {
  const current = fakeDeps({
    applicationsCopy: async () => sameBundle('0.1.0-beta.17', true),
  });
  assert.equal(
    await runInstallLocation(current.deps, INSTALL_ACTION.OPEN_INSTALLED),
    true,
  );
  assert.deepEqual(current.calls, ['open']);
  const olderRunning = fakeDeps({
    applicationsCopy: async () => sameBundle('0.1.0-beta.16', true),
  });
  assert.equal(
    await runInstallLocation(
      olderRunning.deps,
      INSTALL_ACTION.QUIT_OLDER_FIRST,
    ),
    true,
  );
  assert.deepEqual(olderRunning.calls, []);
});

void test('the Applications copy counts as running only when a process runs the packaged executable', () => {
  const packaged = '/Applications/Gyblos.app/Contents/MacOS/gyblos-desktop';
  assert.equal(
    runsApplicationsCopy(
      `/usr/libexec/xpcproxy\n${packaged}\n`,
      'gyblos-desktop',
    ),
    true,
  );
  assert.equal(
    runsApplicationsCopy(`/usr/bin/tail -f ${packaged}\n`, 'gyblos-desktop'),
    false,
  );
  assert.equal(
    runsApplicationsCopy(
      '/Applications/Gyblos.app/Contents/MacOS/Gyblos\n',
      'gyblos-desktop',
    ),
    false,
  );
});

void test('a move or an open that throws resolves to false, so no error text crosses the bridge', async () => {
  const failingMove = fakeDeps({
    moveToApplications: () => {
      throw new Error('/Volumes/Gyblos/Gyblos.app: disk full');
    },
  });
  assert.equal(
    await runInstallLocation(failingMove.deps, INSTALL_ACTION.MOVE),
    false,
  );
  const failingOpen = fakeDeps({
    applicationsCopy: async () => sameBundle('0.1.0-beta.17', true),
    openApplications: async () => {
      throw new Error('LaunchServices refused /Applications/Gyblos.app');
    },
  });
  assert.equal(
    await runInstallLocation(failingOpen.deps, INSTALL_ACTION.OPEN_INSTALLED),
    false,
  );
});

void test('the install prompt cannot be submitted twice and re-reads the prompt after a refusal', async () => {
  const source = await readFile(
    'apps/desktop/src/ui/InstallLocationPrompt.tsx',
    'utf8',
  );
  assert.match(source, /submitting\.current/);
  assert.match(source, /disabled=\{pending\}/);
  assert.match(source, /desktopInstall\s*\?\.prompt\(\)/);
});

void test('the renderer prompt is exactly the four fields the host sends', () => {
  const valid = {
    title: 'Move Gyblos to Applications?',
    description: 'Copy it into Applications.',
    confirm: 'Move',
    action: INSTALL_ACTION.MOVE,
  };
  assert.deepEqual(parseInstallPrompt(valid), valid);
  assert.equal(parseInstallPrompt({ ...valid, extra: 'x' }), null);
  assert.equal(parseInstallPrompt({ ...valid, action: undefined }), null);
});

void test('a failed move reports a static phase and code, never the error text', async () => {
  const reports: string[] = [];
  const { deps } = fakeDeps({
    moveToApplications: () => {
      throw new Error('/Volumes/Gyblos/Gyblos.app: disk full');
    },
    report: (phase, code) => reports.push(`${phase}:${code}`),
  });
  assert.equal(await runInstallLocation(deps, INSTALL_ACTION.MOVE), false);
  assert.deepEqual(reports, [
    `${INSTALL_LOCATION.DIAGNOSTICS.PHASE.MOVE}:${INSTALL_LOCATION.DIAGNOSTICS.CODE.MOVE_FAILED}`,
  ]);
});

void test('a move or an open the system refuses reports the same static failure as one that throws', async () => {
  const reports: string[] = [];
  const refusedOpen = fakeDeps({
    applicationsCopy: async () => sameBundle('0.1.0-beta.17', true),
    openApplications: async () => false,
    report: (phase, code) => reports.push(`${phase}:${code}`),
  });
  assert.equal(
    await runInstallLocation(refusedOpen.deps, INSTALL_ACTION.OPEN_INSTALLED),
    false,
  );
  const refusedMove = fakeDeps({
    moveToApplications: () => false,
    report: (phase, code) => reports.push(`${phase}:${code}`),
  });
  assert.equal(
    await runInstallLocation(refusedMove.deps, INSTALL_ACTION.MOVE),
    false,
  );
  assert.deepEqual(reports, [
    `${INSTALL_LOCATION.DIAGNOSTICS.PHASE.OPEN}:${INSTALL_LOCATION.DIAGNOSTICS.CODE.OPEN_FAILED}`,
    `${INSTALL_LOCATION.DIAGNOSTICS.PHASE.MOVE}:${INSTALL_LOCATION.DIAGNOSTICS.CODE.MOVE_FAILED}`,
  ]);
});

void test('a copy under another bundle name never prompts, so a move cannot replace a different app', async () => {
  const { deps } = fakeDeps({
    bundlePath: () => '/Users/me/Downloads/Gyblos 2.app',
  });
  assert.equal(await installLocationPrompt(deps), null);
});

void test('the bundle name the prompt guards is the packaged product name', () => {
  assert.equal(INSTALL_LOCATION.BUNDLE_NAME, `${DESKTOP_PACKAGE.name}.app`);
});
