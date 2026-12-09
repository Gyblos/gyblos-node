import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { desktopOnboardingPaths } from '@gyblos/config/home-desktop';
import { ONBOARDING_MARKER } from '@gyblos/desktop/onboarding-state';
import { desktopOnboardingStore } from '@gyblos/desktop/onboarding-store';
import { cleanupDesktopSession } from '@gyblos/desktop/session-cleanup';

function temporary(prefix: string) {
  return mkdtempSync(join(tmpdir(), prefix));
}

void test('a finished onboarding marker survives a restart after the renderer session directory is discarded', async () => {
  const profile = temporary('gyblos-onboarding-profile-');
  const session = temporary('gyblos-onboarding-session-');
  try {
    await desktopOnboardingStore(profile).write(ONBOARDING_MARKER.VERIFIED);
    assert.equal(
      cleanupDesktopSession(session, () => assert.fail('cleanup failed')),
      true,
    );
    assert.equal(
      await desktopOnboardingStore(profile).read(),
      ONBOARDING_MARKER.VERIFIED,
    );
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(session, { recursive: true, force: true });
  }
});

void test('the onboarding marker file lives in the desktop profile and holds only the marker', async () => {
  const profile = temporary('gyblos-onboarding-profile-');
  try {
    await desktopOnboardingStore(profile).write(ONBOARDING_MARKER.SKIPPED);
    const path = desktopOnboardingPaths(profile).state;
    assert.equal(path, join(profile, 'desktop-onboarding-v1.json'));
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
      marker: ONBOARDING_MARKER.SKIPPED,
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

void test('the stored marker is read strictly and unreadable state never opens the gate', async () => {
  const profile = temporary('gyblos-onboarding-profile-');
  try {
    const store = desktopOnboardingStore(profile);
    assert.equal(await store.read(), null);
    const path = desktopOnboardingPaths(profile).state;
    writeFileSync(path, '{"marker":"yes"}');
    assert.equal(await store.read(), null);
    writeFileSync(path, 'not json');
    assert.equal(await store.read(), null);
    await assert.rejects(store.write('yes'));
    await assert.rejects(store.write(undefined));
    await store.write(ONBOARDING_MARKER.RESTORED);
    assert.equal(await store.read(), ONBOARDING_MARKER.RESTORED);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
