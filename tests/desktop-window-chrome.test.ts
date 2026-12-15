// Native control configuration is pure; no Electron process or platform APIs are started.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESKTOP,
  dockIconFile,
  windowChrome,
  windowPlatform,
  windowPreferences,
} from '@gyblos/desktop/window-chrome';

void test('window chrome retains native controls and leaves startup windows unchanged', () => {
  assert.deepEqual(windowChrome('darwin'), {
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 15 },
  });
  for (const platform of ['linux']) {
    assert.deepEqual(windowChrome(platform), {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        height: 44,
        color: '#00000000',
        symbolColor: '#808080',
      },
    });
  }
  for (const platform of ['darwin', 'linux', 'unknown', null]) {
    assert.deepEqual(windowChrome(platform, true), {});
  }
});
void test('packaged windows refuse devtools while local runs keep them', () => {
  for (const packaged of [true, false])
    assert.deepEqual(windowPreferences('/app/preload.cjs', packaged), {
      preload: '/app/preload.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !packaged,
    });
});
void test('macOS uses the bundle Dock icon when packaged and overrides it only in development', () => {
  assert.equal(dockIconFile('darwin', true), null);
  assert.equal(dockIconFile('darwin', false), DESKTOP.ICON_FILE);
});
void test('non-macOS platforms never receive a runtime Dock icon', () => {
  for (const platform of ['linux', 'web', null])
    for (const packaged of [true, false])
      assert.equal(dockIconFile(platform, packaged), null);
});
void test('renderer platform metadata is allowlisted and unknown hosts use the browser layout', () => {
  for (const platform of ['darwin', 'linux', 'web'])
    assert.equal(windowPlatform(platform), platform);
  assert.equal(windowPlatform('win32'), 'web');
  for (const platform of [undefined, null, {}, 'process', '/private/path']) {
    assert.equal(windowPlatform(platform), 'web');
    assert.deepEqual(windowChrome(platform), {});
  }
});
