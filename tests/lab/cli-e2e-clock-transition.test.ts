import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { buyerProfile } from '@gyblos/buyer/profile-session';
import { sessionAccess } from '@gyblos/buyer/session-access';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { acceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { batchDeferred } from '../support/batch-deferred';
import { role } from '../support/buyer-init';
import { cliE2eClock } from '../support/cli-e2e-clock';

void test('an active buyer accepts its session throughout short and long clock jumps', async (t) => {
  const workspace = await createAcceptanceWorkspace();
  t.after(() => workspace.close());
  const { environment } = workspace;
  const file = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig);
  await writeFile(file, JSON.stringify(role()), { mode: 0o600 });
  const issuer = acceptanceIssuer();
  const clock = await cliE2eClock(workspace.root);
  const start = Date.now();
  t.mock.method(Date, 'now', () => start);
  const now = () => start + Number(readFileSync(clock.path, 'utf8'));
  await issuer.login(environment, now());
  const profile = buyerProfile(environment, role().nodeId, issuer.keys, now);
  const request = t.mock.fn(async () =>
    assert.fail('unexpected issuer request'),
  );
  const access = sessionAccess(profile, request, now);
  try {
    assert.ok(await access.check());
    const renew = async (at: number) => {
      assert.ok(
        await access.check(),
        'previous session expired before renewal',
      );
      await issuer.login(environment, at);
      assert.ok(
        await access.check(),
        'replacement rejected before clock publication',
      );
    };
    for (const jump of [5_000, 600_000]) {
      const before = now();
      await clock.advance(jump, [renew], true);
      assert.equal(now(), before + jump);
      assert.ok(await access.check());
    }
    assert.equal(request.mock.callCount(), 0);
  } finally {
    access.close();
  }
});

void test('failed renewal leaves no late write and publishes no clock jump', async (t) => {
  const workspace = await createAcceptanceWorkspace();
  t.after(() => workspace.close());
  const clock = await cliE2eClock(workspace.root);
  const release = batchDeferred<void>();
  let rejected = false;
  let lateWrite = false;
  const failure = new Error('synthetic renewal failure');
  const advancing = clock.advance(5_000, [
    async () => {
      throw failure;
    },
    async () => {
      await release.promise;
      lateWrite = rejected;
    },
  ]);
  await assert.rejects(advancing, failure);
  rejected = true;
  release.resolve();
  await Promise.resolve();
  assert.equal(lateWrite, false);
  assert.equal(readFileSync(clock.path, 'utf8'), '0');
});
