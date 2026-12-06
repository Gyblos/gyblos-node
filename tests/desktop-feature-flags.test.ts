import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DESKTOP_FEATURE,
  desktopPortalSharingEnabled,
} from '@gyblos/desktop/feature-flags';

void test('portal sharing stays dark unless the development flag is explicitly enabled', () => {
  assert.equal(desktopPortalSharingEnabled({}), false);
  for (const value of ['', '0', 'false', 'true', 'yes'])
    assert.equal(
      desktopPortalSharingEnabled({
        [DESKTOP_FEATURE.PORTAL_SHARING]: value,
      }),
      false,
    );
  assert.equal(
    desktopPortalSharingEnabled({
      [DESKTOP_FEATURE.PORTAL_SHARING]: '1',
    }),
    true,
  );
});
