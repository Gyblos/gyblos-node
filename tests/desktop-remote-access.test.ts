import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isRemoteAccessLive,
  parseRemoteAccessState,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
} from '@gyblos/desktop/remote-access-model';
import { parseUsdcApiState } from '@gyblos/desktop/usdc-api-model';

const online = {
  state: REMOTE_ACCESS_STATE.ONLINE,
  url: 'https://synthetic-name.trycloudflare.com/v1',
  inFlight: 0,
  ready: true,
  draining: false,
};
void test('a valid online status parses with its public tunnel URL', () => {
  const state = parseRemoteAccessState(structuredClone(online));
  assert.equal(state.state, REMOTE_ACCESS_STATE.ONLINE);
  assert.equal(state.url, 'https://synthetic-name.trycloudflare.com/v1');
});
void test('offline and binary-missing statuses carry no URL', () => {
  for (const state of [
    REMOTE_ACCESS_STATE.OFF,
    REMOTE_ACCESS_STATE.BINARY_MISSING,
    REMOTE_ACCESS_STATE.STARTING,
    REMOTE_ACCESS_STATE.ERROR,
  ]) {
    const parsed = parseRemoteAccessState({
      state,
      url: null,
      inFlight: null,
      ready: false,
      draining: false,
    });
    assert.equal(parsed.url, null);
  }
});
void test('a URL outside online state is rejected', () => {
  assert.throws(() =>
    parseRemoteAccessState({ ...online, state: REMOTE_ACCESS_STATE.OFF }),
  );
});
void test('public URLs reject loopback, plain http, credentials, query, hash and IPs', () => {
  const bad = [
    'http://synthetic-name.trycloudflare.com/v1',
    'https://127.0.0.1/v1',
    'https://localhost/v1',
    'https://user@synthetic-name.trycloudflare.com/v1',
    'https://synthetic-name.trycloudflare.com/v1?x=1',
    'https://synthetic-name.trycloudflare.com/v1#x',
    'https://synthetic-name.trycloudflare.com/v1?',
    'https://synthetic-name.trycloudflare.com/v1#',
    'https://synthetic-name.trycloudflare.com/v1?#',
    'https://203.0.113.9/v1',
    'https://synthetic-name.trycloudflare.com/other',
    'https://synthetic-name.trycloudflare.com/',
    'https://synthetic-name.trycloudflare.com',
    'https://synthetic-name.trycloudflare.com/v1/extra',
    'https://synthetic_name.trycloudflare.com/v1',
    'https://printer.local/v1',
    'https://nas.lan/v1',
    'https://service.internal/v1',
    'https://gw.home.arpa/v1',
    'https://example-tunnel.invalid/v1',
    'https://probe.test/v1',
    'https://tunnel.example/v1',
    'https://-bad.trycloudflare.com/v1',
    'ftp://synthetic-name.trycloudflare.com/v1',
  ];
  for (const url of bad)
    assert.throws(() => parseRemoteAccessState({ ...online, url }), url);
});
void test('over-length and non-string URLs are rejected', () => {
  assert.throws(() =>
    parseRemoteAccessState({
      ...online,
      url: 'https://' + 'a'.repeat(300) + '.com/v1',
    }),
  );
  assert.throws(() => parseRemoteAccessState({ ...online, url: 42 }));
});
void test('non-string in-flight counts and malformed states are rejected', () => {
  assert.throws(() => parseRemoteAccessState({ ...online, inFlight: '2' }));
  assert.throws(() => parseRemoteAccessState({ ...online, state: 'broken' }));
  assert.throws(() => parseRemoteAccessState(null));
  assert.throws(() => parseRemoteAccessState({ ...online, extra: true }));
});
void test('offline states reject a non-null in-flight count', () => {
  assert.throws(() =>
    parseRemoteAccessState({
      ...online,
      state: REMOTE_ACCESS_STATE.OFF,
      url: null,
      inFlight: 3,
    }),
  );
});
void test('loopback validators keep rejecting public-style input unchanged', () => {
  const state = {
    snapshot: null,
    policyId: null,
    url: null,
    model: null,
    copyable: [],
    error: null,
  };
  assert.doesNotThrow(() => parseUsdcApiState(structuredClone(state)));
  assert.throws(() =>
    parseUsdcApiState({
      ...state,
      snapshot: null,
      url: 'https://x.trycloudflare.com/v1',
    }),
  );
});
void test('the remote action catalog covers exactly the approved contract', () => {
  assert.deepEqual(
    Object.values(REMOTE_ACCESS_ACTION).sort(),
    ['copy-url', 'disable', 'enable', 'retry', 'status'].sort(),
  );
});

void test('live remote states keep the renderer observing the tunnel', () => {
  assert.equal(isRemoteAccessLive(REMOTE_ACCESS_STATE.STARTING), true);
  assert.equal(isRemoteAccessLive(REMOTE_ACCESS_STATE.ONLINE), true);
  assert.equal(isRemoteAccessLive(REMOTE_ACCESS_STATE.OFF), false);
  assert.equal(isRemoteAccessLive(REMOTE_ACCESS_STATE.ERROR), false);
  assert.equal(isRemoteAccessLive(REMOTE_ACCESS_STATE.BINARY_MISSING), false);
});
