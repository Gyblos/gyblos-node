import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { desktopLogin } from '@gyblos/buyer/desktop-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import {
  LOGIN_ACTION as A,
  parseLoginState,
  LOGIN_STATE as S,
  WELCOME_STATUS as W,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { allowedLoginAction } from '@gyblos/desktop/login-model';
import {
  BUYER_AUTH_ERRORS as ERROR,
  BUYER_AUTH_ROUTES as R,
} from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { batchDeferred } from './support/batch-deferred';
import { grantedCredit, session } from './support/buyer-session';

type Reply = () => Promise<unknown>;
const down: Reply = () => Promise.reject(new Error(ERROR.UNAVAILABLE));

async function buyer(
  t: TestContext,
  replies: { claim: Reply; status: Reply },
  other: () => Promise<undefined> = async () => undefined,
) {
  const root = await mkdtemp(join(tmpdir(), 'desktop-credit-choice-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'buyer'), { mode: 0o700 });
  const profile = buyerProfile(
    { GYBLOS_HOME: root },
    vector.buyerNodeId,
    [vector.key],
    () => vector.now,
  );
  await profile.login(session, true);
  const states: LoginState[] = [];
  const login = desktopLogin({
    otherProfile: other,
    profile,
    nodeId: vector.buyerNodeId,
    now: () => vector.now,
    wait: async () => {},
    request: async (route) => {
      if (route === R.LOGOUT) return { revoked: true };
      return route === R.CREDIT_CLAIM ? replies.claim() : replies.status();
    },
    publish: (state) => states.push(state),
  });
  return {
    login,
    choice: async () => (await profile.read())?.useUsdc,
    last: () => states.at(-1),
    view() {
      const state = parseLoginState(states.at(-1));
      assert.ok(state.phase === S.ACTIVE);
      return state;
    },
  };
}

const refusals: Record<string, Reply> = {
  'campaign full': async () => ({ status: W.FULL }),
  'account too young': async () => ({ status: W.YOUNG }),
  ...Object.fromEntries(
    [
      ERROR.INVALID,
      ERROR.UNAUTHORIZED,
      ERROR.DENIED,
      ERROR.EXPIRED,
      ERROR.RATE_LIMITED,
    ].map((code) => [code, () => Promise.reject(new Error(code))]),
  ),
};
for (const [name, claim] of Object.entries(refusals))
  void test(
    'a refused Claim gives back the earlier choice: ' + name,
    async (t) => {
      let refused = false;
      const f = await buyer(t, {
        status: down,
        claim: () => (refused ? claim() : down()),
      });
      refused = true;
      await f.login.welcome(true);
      assert.equal(await f.choice(), undefined);
      assert.equal(f.view().useUsdc, undefined);
      refused = false;
      await f.login.welcome(true);
      await f.login.welcome(false, true);
      assert.equal(await f.choice(), true);
      refused = true;
      await f.login.welcome(true);
      assert.equal(await f.choice(), true);
      assert.equal(f.view().useUsdc, true);
    },
  );

const uncertain: Record<string, Reply> = {
  'no answer': down,
  'unreadable answer': async () => null,
  'already claimed': async () => ({ status: W.OTHER }),
  'grant expired': async () => ({ status: W.EXPIRED }),
};
for (const [name, claim] of Object.entries(uncertain))
  void test(
    'a Claim that may have been granted never returns to the wallet by itself: ' +
      name,
    async (t) => {
      let status = down;
      const f = await buyer(t, { claim, status: () => status() });
      await f.login.welcome(true);
      await f.login.welcome(false);
      assert.equal(await f.choice(), false);
      assert.ok(allowedLoginAction(f.view(), A.CREDIT_USDC));
      status = async () => grantedCredit;
      await f.login.welcome(false);
      assert.equal(await f.choice(), false);
      assert.equal(f.view().welcome?.status, W.GRANTED);
    },
  );

void test('the switch to USDC is saved and shown while the credit service does not answer', async (t) => {
  const answer = batchDeferred<void>();
  const first = batchDeferred<void>();
  const second = batchDeferred<void>();
  const calls = [first, second];
  const f = await buyer(t, {
    claim: down,
    status: () => {
      calls.shift()?.resolve();
      return answer.promise;
    },
  });
  await f.login.welcome(true);
  const check = f.login.welcome(false);
  await first.promise;
  const change = f.login.welcome(false, true);
  await Promise.race([change, second.promise]);
  const saved = await f.choice();
  const shown = f.view().useUsdc;
  answer.resolve();
  await Promise.all([check, change]);
  assert.equal(saved, true);
  assert.equal(shown, true);
  assert.equal(f.view().useUsdc, true);
  assert.equal(f.view().welcome?.status, W.UNAVAILABLE);
});

void test('signing out while a switch to USDC is being shown stays signed out', async (t) => {
  const reached = batchDeferred<void>();
  const release = batchDeferred<void>();
  let reads = Infinity;
  const f = await buyer(t, { claim: down, status: down }, async () => {
    reads -= 1;
    if (reads !== 0) return undefined;
    reached.resolve();
    await release.promise;
    return undefined;
  });
  await f.login.welcome(true);
  reads = 2;
  const pending = f.login.welcome(false, true);
  await reached.promise;
  await f.login.logout(false);
  release.resolve();
  await pending;
  assert.equal(f.last()?.phase, S.OUT);
});
