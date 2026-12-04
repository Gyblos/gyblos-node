import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseRemoteAccessRequest,
  parseRemoteAccessStatus,
  parseRemotePublicUrl,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
} from '@gyblos/desktop/remote-access-model';

void test('the remote access status validator accepts the exact mockup state machine', () => {
  for (const state of Object.values(REMOTE_ACCESS_STATE)) {
    const status = parseRemoteAccessStatus({
      state,
      url:
        state === REMOTE_ACCESS_STATE.ONLINE
          ? 'https://gateway.example.com'
          : null,
      inFlight: null,
      ready: state === REMOTE_ACCESS_STATE.ONLINE,
      draining: false,
    });
    assert.equal(status.state, state);
  }
  const online = parseRemoteAccessStatus({
    state: REMOTE_ACCESS_STATE.ONLINE,
    url: 'https://gateway.example.com',
    inFlight: 2,
    ready: true,
    draining: true,
  });
  assert.equal(online.inFlight, 2);
  assert.equal(online.draining, true);
});

void test('remote access status rejects secrets, extra keys, malformed URLs and negative counts', () => {
  const secret = 'synthetic-token-canary';
  const valid = {
    state: REMOTE_ACCESS_STATE.ONLINE,
    url: 'https://gateway.example.com',
    inFlight: 0,
    ready: true,
    draining: false,
  };
  assert.throws(() => parseRemoteAccessStatus({ ...valid, token: secret }));
  assert.throws(() =>
    parseRemoteAccessStatus({
      ...valid,
      url: `https://gateway.example.com/${secret}`,
    }),
  );
  assert.throws(() => parseRemoteAccessStatus({ ...valid, url: secret }));
  assert.throws(() => parseRemoteAccessStatus({ ...valid, inFlight: -1 }));
  assert.throws(() => parseRemoteAccessStatus({ ...valid, inFlight: 1.5 }));
});

void test('the public URL validator accepts only a bare HTTPS origin', () => {
  assert.equal(
    parseRemotePublicUrl('https://gateway.example.com'),
    'https://gateway.example.com',
  );
  assert.equal(
    parseRemotePublicUrl('https://abc-def.trycloudflare.com'),
    'https://abc-def.trycloudflare.com',
  );
  for (const value of [
    'http://gateway.example.com',
    'https://user@example.com',
    'https://user:password@example.com',
    'https://example.com/path',
    'https://example.com/?x=1',
    'https://example.com/#fragment',
    'https://example.com/',
    '127.0.0.1',
    '',
    'https://127.0.0.1',
    'https://[::1]',
    'https://localhost',
    'https://printer.local',
    'https://nas.lan',
    'https://service.internal',
    'https://gw.home.arpa',
    'https://example-tunnel.invalid',
    'https://probe.test',
    'https://singlelabel',
    'https://bad_label.example.com',
  ])
    assert.equal(parseRemotePublicUrl(value), undefined);
});

void test('remote access requests admit lifecycle actions and bound setup input', () => {
  for (const action of Object.values(REMOTE_ACCESS_ACTION)) {
    const request = parseRemoteAccessRequest({ action });
    assert.equal(request.action, action);
  }
  const start = parseRemoteAccessRequest({
    action: REMOTE_ACCESS_ACTION.ENABLE,
    publicUrl: 'https://gateway.example.com',
    token: 'synthetic-token-canary',
  });
  assert.equal(start.publicUrl, 'https://gateway.example.com');
  assert.equal(start.token, 'synthetic-token-canary');
  assert.throws(() =>
    parseRemoteAccessRequest({
      action: REMOTE_ACCESS_ACTION.STATUS,
      token: 'synthetic-token-canary',
    }),
  );
  assert.throws(() =>
    parseRemoteAccessRequest({
      action: REMOTE_ACCESS_ACTION.ENABLE,
      publicUrl: 'http://gateway.example.com',
    }),
  );
  assert.throws(() =>
    parseRemoteAccessRequest({
      action: REMOTE_ACCESS_ACTION.ENABLE,
      token: 'bad\nsecret',
    }),
  );
  assert.throws(() =>
    parseRemoteAccessRequest({
      action: REMOTE_ACCESS_ACTION.ENABLE,
      token: 'synthetic-token-canary ',
    }),
  );
  assert.throws(() =>
    parseRemoteAccessRequest({
      action: REMOTE_ACCESS_ACTION.ENABLE,
      token: 'x'.repeat(8193),
    }),
  );
});
