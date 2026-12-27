import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { sessionAccess } from '@gyblos/buyer/session-access';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { session } from './support/buyer-session';
import { replaceDuringReads } from './support/file-replacement';

void test(
  'a profile replaced while it is read keeps the session and its running work',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'buyer-profile-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const environment = { GYBLOS_HOME: root };
    await mkdir(join(root, 'buyer'), { mode: 0o700 });
    const file = rolePathIn(
      environment,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerProfile,
    );
    const profile = buyerProfile(
      environment,
      vector.buyerNodeId,
      [vector.key],
      () => vector.now,
    );
    await profile.login(session, true);
    const access = sessionAccess(
      profile,
      async () => assert.fail('no remote check'),
      () => vector.now,
    );
    t.after(() => access.close());
    assert.equal(await access.check(), true);
    const active = new AbortController();
    access.watch(active, () => true);
    const restore = await replaceDuringReads(
      file,
      await readFile(file, 'utf8'),
      1,
    );
    try {
      assert.equal(await access.check(), true);
    } finally {
      restore();
    }
    assert.equal(active.signal.aborted, false);
  },
);
