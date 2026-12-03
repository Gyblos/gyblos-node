import assert from 'node:assert/strict';
import { Socket } from 'node:net';
import test from 'node:test';

import { addressScope, gatewayExposure } from '@gyblos/buyer/gateway-exposure';

const facts = { platform: 'linux', systemd: false, container: false } as const;
const local = { listenHost: '127.0.0.1', facts };

void test('address scope covers IP ranges and local names without DNS', () => {
  const cases = {
    loopback: ['LOCALHOST.', '127.255.255.255', '[::1]', '::ffff:127.0.0.1'],
    any: ['0.0.0.0', '::'],
    private: [
      '10.0.0.1',
      '172.16.0.0',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.0.0',
      '100.64.0.0',
      '100.127.255.255',
      'fc00::1',
      'fdff::1',
      'febf::1',
      'fe80::1%en0',
      'box',
      'box.local',
      'box.lan.',
      'box.internal',
      'box.home.arpa',
    ],
    public: ['172.32.0.0', '100.128.0.0', '2606:4700::1'],
    name: ['gateway.example', 'box.local.example'],
  };
  for (const [scope, hosts] of Object.entries(cases))
    for (const host of hosts) assert.equal(addressScope(host), scope, host);
});

void test('configuration determines exposure without making a connection or fetching', (t) => {
  const connect = t.mock.method(Socket.prototype, 'connect', () =>
    assert.fail('unexpected connection'),
  );
  const fetch = t.mock.method(globalThis, 'fetch', () =>
    assert.fail('unexpected fetch'),
  );
  const url = 'https://gateway.example';
  const configured = gatewayExposure({ ...local, publicUrl: url });
  assert.equal(configured.mode, 'public');
  assert.equal(configured.reachableFromInternet, null);
  const active = gatewayExposure({
    ...local,
    publicUrl: url,
    tunnelActive: true,
  });
  assert.equal(active.reachableFromInternet, true);
  assert.equal(active.publicUrl, url);
  assert.match(
    active.reasons.join(' '),
    /provider.*traffic, including the API keys/,
  );
  const mistaken = gatewayExposure({
    ...local,
    publicUrl: 'https://localhost',
    tunnelActive: true,
  });
  assert.equal(mistaken.reachableFromInternet, true);
  assert.match(
    mistaken.reasons.join(' '),
    /public URL points at this computer/i,
  );
  assert.equal(
    gatewayExposure({ ...local, listenHost: '10.1.2.3' }).mode,
    'lan',
  );
  assert.equal(connect.mock.callCount() + fetch.mock.callCount(), 0);
});

for (const listenHost of ['0.0.0.0', '::']) {
  void test(`wildcard listener ${listenHost} has public exposure and unknown reachability`, () => {
    const wide = gatewayExposure({ ...local, listenHost });
    assert.equal(wide.mode, 'public');
    assert.equal(wide.reachableFromInternet, null);
    assert.ok(
      wide.reasons.includes(
        'plain HTTP: API keys cross the network unencrypted',
      ),
    );
    assert.match(wide.reasons.join(' '), /all interfaces/i);
  });
}

void test('an active tunnel exposes the gateway even without a usable public URL', () => {
  for (const publicUrl of [undefined, 'invalid', 'https://box.local']) {
    const report = gatewayExposure({ ...local, tunnelActive: true, publicUrl });
    assert.equal(report.mode, 'public');
    assert.equal(report.reachableFromInternet, true);
    assert.ok(
      report.reasons.includes(
        'The active tunnel has no usable public URL configured.',
      ),
    );
  }
});

void test('personal-computer warnings reflect platform facts even with a service installed', () => {
  for (const [platform, systemd, container, personal] of [
    ['darwin', true, false, true],
    ['win32', false, false, true],
    ['linux', true, false, false],
    ['linux', false, true, false],
    ['linux', false, false, true],
  ] as const) {
    const config = {
      ...local,
      facts: { platform, systemd, container },
      serviceInstalled: true,
    };
    const report = gatewayExposure({
      ...config,
      publicUrl: 'https://edge.example',
    });
    assert.equal(report.personalComputer, personal);
    assert.equal(
      report.reasons.includes(
        'keys work only while this computer is on, awake and online',
      ),
      personal,
    );
    assert.deepEqual(gatewayExposure(config).reasons, [
      'Only the loopback listener is configured.',
    ]);
  }
});
