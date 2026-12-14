import assert from 'node:assert/strict';
import test from 'node:test';

import { unlockMarkedWallet } from '@gyblos/desktop/wallet-startup';

interface FakeSession {
  unlocks: number;
  unlockExisting(): Promise<unknown>;
}

function fakeSession(): FakeSession {
  const session: FakeSession = {
    unlocks: 0,
    unlockExisting: async () => {
      session.unlocks += 1;
      return undefined;
    },
  };
  return session;
}

void test('a wallet without an onboarding marker is not unlocked at startup', async () => {
  const session = fakeSession();
  await unlockMarkedWallet(session, async () => null);
  assert.equal(session.unlocks, 0);
});

void test('a wallet with an onboarding marker is unlocked at startup', async () => {
  const session = fakeSession();
  await unlockMarkedWallet(session, async () => 'marker');
  assert.equal(session.unlocks, 1);
});

void test('an unreadable onboarding marker leaves the wallet locked and never rejects', async () => {
  const session = fakeSession();
  await unlockMarkedWallet(session, async () => {
    throw new Error('unreadable marker');
  });
  assert.equal(session.unlocks, 0);
});
