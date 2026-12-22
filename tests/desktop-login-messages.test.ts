import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LOGIN_ACTION as A,
  parseLoginState,
  LOGIN_STATE as S,
} from '@gyblos/config/desktop-login';
import { allowedLoginAction, loginSession } from '@gyblos/desktop/login-model';

void test('Desktop rejects malformed utility messages and strips extra fields', () => {
  assert.throws(() => parseLoginState({ phase: S.ACTIVE, accountId: '42' }));
  assert.throws(() => parseLoginState({ phase: S.CODE, code: A.START }));
  assert.deepEqual(parseLoginState({ phase: S.OUT, token: 'secret' }), {
    phase: S.OUT,
  });
});
void test('renderer actions cannot activate, rotate or replace a session', async () => {
  const locked = { phase: S.OUT };
  assert.equal(allowedLoginAction(locked, A.START), true);
  for (const action of [
    A.LINK,
    A.REFRESH,
    A.LOGOUT,
    S.ACTIVE,
    { phase: S.ACTIVE },
  ]) {
    assert.equal(allowedLoginAction(locked, action), false);
  }
  assert.equal(
    allowedLoginAction({ phase: S.CODE, code: 'DEMO-1234' }, A.LINK),
    false,
  );
  assert.equal(
    allowedLoginAction({ phase: S.LINK, accountId: '42' }, A.LINK),
    true,
  );
});

void test('device code copy only writes the current host code during authorization', async (t) => {
  const bridge = loginSession({
    closed: () => false,
    observe: () => {},
    display: () => {},
    restart: () => {},
    suspend: () => {},
    post: () => {},
    unlock: () => {},
  });
  t.after(() => bridge.clear());
  const written: string[] = [];
  const copy = () =>
    bridge.copyCode((value) => {
      written.push(value);
    });
  assert.equal(await copy(), false);
  bridge.receive({ phase: S.CODE, code: 'DEMO-1234' });
  assert.equal(await copy(), true);
  const denied = Promise.reject(new Error('synthetic refusal'));
  void denied.catch(() => {});
  assert.equal(await bridge.copyCode(() => denied), false);
  assert.equal(
    await bridge.copyCode(() => {
      throw new Error();
    }),
    false,
  );
  bridge.receive({ phase: S.OUT });
  assert.equal(await copy(), false);
  assert.deepEqual(written, ['DEMO-1234']);
});
