import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESKTOP_FEATURE,
  desktopPortalEnabled,
} from '@gyblos/desktop/feature-flags';

void test('the portal feature stays dark unless the development flag is explicitly enabled', () => {
  assert.equal(desktopPortalEnabled({}), false);
  for (const value of ['', '0', 'false', 'true', 'yes'])
    assert.equal(
      desktopPortalEnabled({
        [DESKTOP_FEATURE.PORTAL]: value,
      }),
      false,
    );
  assert.equal(
    desktopPortalEnabled({
      [DESKTOP_FEATURE.PORTAL]: '1',
    }),
    true,
  );
});
