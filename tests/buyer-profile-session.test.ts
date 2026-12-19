import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import {
  sessionAccess,
  startWithBuyerAccess,
} from '@gyblos/buyer/session-access';
import { BUYER_AUTH_STATUS } from '@gyblos/protocol/buyer-auth';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { batchDeferred } from './support/batch-deferred';
import { session, token } from './support/buyer-session';

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'buyer-login-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'buyer'), { mode: 0o700 });
  const open = () =>
    buyerProfile(
      { GYBLOS_HOME: root },
      vector.buyerNodeId,
      [vector.key],
      () => vector.now,
    );
  return { open, profile: open() };
}

void test('a profile requires local confirmation and stays bound after logout', async (t) => {
  const { open, profile } = await fixture(t);
  await assert.rejects(profile.login(session, false));
  assert.equal(await profile.read(), undefined);
  await profile.login(session, true);
  assert.equal((await open().read())?.session?.accountId, '42');
  await profile.suspend();
  assert.equal((await open().read())?.session, undefined);
  await assert.rejects(open().login({ ...session, accountId: '43' }, true));
  await open().login(session, false);
  assert.equal((await profile.read())?.accountId, '42');
});

void test('a late session refresh cannot reactivate a signed out profile', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  await profile.suspend();
  await assert.rejects(profile.rotate(session.refreshToken, session));
  assert.equal((await profile.read())?.session, undefined);
});

void test('invalid credentials cannot bind a profile', async (t) => {
  const { profile } = await fixture(t);
  await assert.rejects(
    profile.login({ ...session, accessToken: 'invalid' }, true),
  );
  await assert.rejects(
    profile.login({ ...session, expiresAt: session.expiresAt + 1000 }, true),
  );
  assert.equal(await profile.read(), undefined);
});

void test('device authorization requests only the device code and confirms the first account locally', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const prompts: string[] = [];
  const replies: unknown[] = [
    {
      deviceToken: 'cd'.repeat(32),
      verificationUri: 'https://github.com/login/device',
      userCode: 'ABCD-1234',
      interval: 5,
      expiresIn: 900,
    },
    { status: BUYER_AUTH_STATUS.PENDING, interval: 8 },
    session,
  ];
  await buyerSignIn(profile, vector.buyerNodeId, async () => replies.shift(), {
    now: () => vector.now,
    wait: async (ms) => {
      prompts.push(String(ms));
    },
    display: (url, code) => prompts.push(url, code),
    confirm: async (id) => {
      prompts.push(id);
      return true;
    },
  });
  assert.deepEqual(prompts, [
    'https://github.com/login/device',
    'ABCD-1234',
    '5000',
    '8000',
    '42',
  ]);
  assert.equal((await profile.read())?.accountId, '42');
});

void test('a failed global logout suspends this profile without claiming remote success', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignOut } = await import('@gyblos/buyer/profile-login');
  await profile.login(session, true);
  await assert.rejects(
    buyerSignOut(profile, true, async () => {
      throw new Error('offline');
    }),
  );
  assert.equal((await profile.read())?.session, undefined);
});

for (const existing of [true, false]) {
  void test(`login cannot overwrite a concurrent profile decision (existing=${existing})`, async (t) => {
    const { profile } = await fixture(t);
    const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
    if (existing) await profile.login(session, true);
    const replies: unknown[] = [
      {
        deviceToken: 'cd'.repeat(32),
        verificationUri: 'https://github.com/login/device',
        userCode: 'ABCD-1234',
        interval: 5,
        expiresIn: 900,
      },
      session,
      { revoked: true },
    ];
    await assert.rejects(
      buyerSignIn(profile, vector.buyerNodeId, async () => replies.shift(), {
        now: () => vector.now,
        wait: async () => {
          if (existing) await profile.suspend();
        },
        display: () => undefined,
        confirm: async () => {
          await profile.login(
            { ...session, refreshToken: 'ef'.repeat(32) },
            true,
          );
          return false;
        },
      }),
    );
    assert.equal(replies.length, 0);
    assert.equal(
      (await profile.read())?.session?.refreshToken,
      existing ? undefined : 'ef'.repeat(32),
    );
  });
}

void test('an idle buyer can distinguish expired proof from an expired session', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  assert.equal(await profile.renewable(session.expiresAt), true);
  assert.equal(await profile.renewable(session.refreshExpiresAt), false);
});

void test('subsecond issuance rounding tolerates refresh expiry within the signed second', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(
    { ...session, refreshExpiresAt: session.refreshExpiresAt + 100 },
    true,
  );
  await assert.rejects(
    profile.login(
      { ...session, refreshExpiresAt: session.refreshExpiresAt + 1000 },
      true,
    ),
  );
});

void test('two processes never send the same refresh token concurrently', async (t) => {
  const { profile, open } = await fixture(t);
  const { renewBuyerSession } = await import('@gyblos/buyer/profile-login');
  await profile.login(session, true);
  let calls = 0;
  const request = async () => {
    calls++;
    return { ...session, refreshToken: 'cc'.repeat(32) };
  };
  const results = await Promise.allSettled(
    [profile, open()].map((p) =>
      renewBuyerSession(p, request, session.refreshToken),
    ),
  );
  assert.equal(calls, 1);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

void test('cleanup failures neither replace the original result nor expose details', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignIn } = await import('@gyblos/buyer/profile-login');
  const phases: string[] = [];
  const replies: unknown[] = [
    {
      deviceToken: 'cd'.repeat(32),
      verificationUri: 'https://github.com/login/device',
      userCode: 'ABCD-1234',
      interval: 5,
      expiresIn: 900,
    },
    session,
  ];
  const reported = {
    ...profile,
    reportCleanup: async (phase: string) => {
      phases.push(phase);
    },
  };
  await assert.rejects(
    buyerSignIn(
      reported,
      vector.buyerNodeId,
      async () => {
        if (!replies.length) throw new Error('private synthetic canary');
        return replies.shift();
      },
      {
        now: () => vector.now,
        wait: async () => {},
        display: () => undefined,
        confirm: async () => false,
      },
    ),
    /unavailable for this profile/,
  );
  assert.deepEqual(phases, ['revoke']);
});
void test('access checks are local and logout cancels queued work before dispatched work', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const access = sessionAccess(
    profile,
    async () => assert.fail('no remote check'),
    () => vector.now,
  );
  t.after(() => access.close());
  assert.equal(await access.check(), true);
  assert.equal(access.buyerAccessToken(), token);
  const queued = new AbortController();
  const active = new AbortController();
  access.watch(queued, () => false);
  access.watch(active, () => true);
  await profile.suspend();
  assert.equal(await access.check(), false);
  assert.equal(queued.signal.aborted, true);
  assert.equal(active.signal.aborted, false);
  t.mock.timers.tick(29999);
  assert.equal(active.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(active.signal.aborted, true);
  assert.equal(active.signal.reason.code, FREE_BUYER_CODES.TIMEOUT);
  assert.equal(access.buyerAccessToken(), undefined);
});

void test('global revocation aborts dispatched work immediately and expired proof denies admission', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  let now = vector.now;
  const access = sessionAccess(
    profile,
    async () => assert.fail('no remote check'),
    () => now,
  );
  t.after(() => access.close());
  assert.equal(await access.check(), true);
  const active = new AbortController();
  access.watch(active, () => true);
  await profile.suspend(true);
  assert.equal(await access.check(), false);
  assert.equal(active.signal.aborted, true);
  assert.equal(active.signal.reason.code, FREE_BUYER_CODES.TIMEOUT);
  await profile.login(session, false);
  assert.equal(await access.check(), true);
  now = session.expiresAt;
  assert.equal(access.valid(), false);
});

void test('one background renewal runs per session and a transient failure does not extend expiry', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  let calls = 0;
  let now = session.expiresAt - 1000;
  const access = sessionAccess(
    profile,
    async () => {
      calls++;
      throw new Error('offline');
    },
    () => now,
  );
  t.after(() => access.close());
  await Promise.all([access.refresh(), access.refresh()]);
  assert.equal(calls, 1);
  assert.equal(await access.check(), true);
  now += 1000;
  assert.equal(await access.check(), false);
});

void test('authenticated startup refuses a signed-out profile before binding and closes access on failed startup', async (t) => {
  const { profile } = await fixture(t);
  const open = () =>
    sessionAccess(
      profile,
      async () => assert.fail('unexpected refresh'),
      () => vector.now,
    );
  const signedOut = open();
  t.after(() => signedOut.close());
  await assert.rejects(
    startWithBuyerAccess(signedOut, async () => assert.fail('must not bind')),
    /BUYER_LOGIN_REQUIRED/,
  );
  await profile.login(session, true);
  assert.equal(await signedOut.check(), false);
  const failed = open();
  t.after(() => failed.close());
  await assert.rejects(
    startWithBuyerAccess(failed, async () => {
      throw new Error('bind failed');
    }),
    /bind failed/,
  );
  assert.equal(await failed.check(), false);
});

void test('authenticated startup shares the verified proof with selection and stops watching on both terminal paths', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  for (const inspect of [false, true]) {
    const access = sessionAccess(
      profile,
      async () => assert.fail('no remote check'),
      () => vector.now,
    );
    t.after(() => access.close());
    const host = await startWithBuyerAccess(
      access,
      async ({ sessionAccess: admission, buyerAccessToken }) => {
        assert.equal(admission.valid(), true);
        assert.equal(buyerAccessToken(), token);
        return {
          close: async () => {},
          inspectAndClose: async (_digest: string) => undefined,
        };
      },
    );
    if (inspect) await host.inspectAndClose?.('synthetic');
    else await host.close();
    assert.equal(access.buyerAccessToken(), undefined);
    assert.equal(await access.check(), false);
  }
});

void test('a pending renewal never blocks the local logout poll', async (t) => {
  const { profile } = await fixture(t);
  await profile.login(session, true);
  t.mock.timers.enable({ apis: ['setInterval'] });
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  let reads = 0;
  const access = sessionAccess(
    {
      ...profile,
      read: () => {
        reads++;
        return profile.read();
      },
    },
    async () => {
      started.resolve();
      await release.promise;
      throw new Error('offline');
    },
    () => session.expiresAt - 1000,
  );
  const pending = access.refresh();
  try {
    await started.promise;
    await profile.suspend();
    const before = reads;
    t.mock.timers.tick(1000);
    assert.ok(reads > before);
    assert.equal(await access.check(), false);
  } finally {
    release.resolve();
    await pending;
    access.close();
  }
});

void test('local logout after a cancelled first login leaves the profile unlinked', async (t) => {
  const { profile } = await fixture(t);
  const { buyerSignOut } = await import('@gyblos/buyer/profile-login');
  const request = t.mock.fn(async () => ({ revoked: true }));
  await buyerSignOut(profile, false, request);
  await assert.rejects(buyerSignOut(profile, true, request));
  assert.equal(request.mock.callCount(), 0);
  assert.equal(await profile.read(), undefined);
});
