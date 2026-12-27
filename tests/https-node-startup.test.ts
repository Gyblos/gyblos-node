import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import http2, { type SecureClientSessionOptions } from 'node:http2';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { writeBuyerConfig } from './support/buyer-config';
import { freePort } from './support/coding-agents/loopback';
import { withHome } from './support/cut-process';
import { HTTPS_TEST_ORIGIN, peerCredentials } from './support/https-peer';
import {
  paidAcceptanceRoles,
  paidBuyerConfiguration,
} from './support/paid-acceptance-config';
import {
  paidAcceptanceEngine,
  paidAcceptanceMeter,
} from './support/paid-acceptance-engine';
import { buyerClient } from './support/session-product-client';
import { sessionProductPayments } from './support/session-product-payments';

async function sellerConfig(home: string, port: number, mode: string) {
  const path = process.env.GYBLOS_CONFIG!;
  const source = await readFile(path, 'utf8');
  const setting = [
    '[transport]',
    `mode = "${mode}"`,
    'https_origin = "' + HTTPS_TEST_ORIGIN + '"',
    'https_bind = "127.0.0.1:' + port + '"',
    '',
  ];
  await writeFile(
    path,
    source.replace('publish = true', 'publish = false') + setting.join('\n'),
  );
  const credentials = await peerCredentials(home);
  for (const [name, data] of [
    [ROLE_FILES.tlsCert, credentials.cert],
    [ROLE_FILES.tlsKey, credentials.key],
  ] as const) {
    await writeFile(rolePathIn(process.env, P2P_ROLES.SELLER, name), data, {
      mode: FILE_MODES.privateFile,
    });
  }
  return credentials.cert;
}

async function buyerConfig(owner: string, nodeId: string) {
  await paidBuyerConfiguration(owner, nodeId, [], 'http://127.0.0.1:9');
  const path = rolePathIn(process.env, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
  const config = parseBuyerSelectionConfig(
    parseBuyerConfigToml(await readFile(path, 'utf8')),
  );
  delete config.discovery;
  delete config.identity;
  config.sellers[0]!.manualTrust = true;
  config.sellers[0]!.httpsOrigin = HTTPS_TEST_ORIGIN;
  config.session = {
    depositAtomic: '100000',
    lifetimeMs: 3600000,
    withdrawDelaySeconds: 900,
  };
  await writeBuyerConfig(path, config);
}

async function run(t: TestContext, home: string, mode: 'https' | 'both') {
  const { createNode } = await import('@gyblos/node');
  const { startBuyer } = await import('@gyblos/buyer/buyer-main');
  const roles = await paidAcceptanceRoles();
  await signInAcceptanceBuyer();
  const finance = await sessionProductPayments(roles);
  const engine = paidAcceptanceEngine();
  const port = await freePort();
  const cert = await sellerConfig(home, port, mode);
  const original = http2.connect;
  let connections = 0;
  t.mock.method(
    http2,
    'connect',
    (origin: string, options: SecureClientSessionOptions) => {
      assert.equal(origin, HTTPS_TEST_ORIGIN);
      assert.equal(options.rejectUnauthorized, true);
      assert.equal(typeof options.lookup, 'function');
      connections++;
      return original('https://127.0.0.1:' + port, { ...options, ca: cert });
    },
  );
  syncBuiltinESMExports();
  const request = globalThis.fetch;
  globalThis.fetch = async () => assert.fail('Unexpected external request');
  let nativeBinds = 0;
  const seller = createNode({
    bind: async () => {
      nativeBinds++;
      throw new Error('synthetic native transport offline');
    },
    createEngine: () => engine.create(),
    payments: async () => finance.seller(),
  });
  await seller.start();
  try {
    assert.equal(nativeBinds, mode === 'both' ? 1 : 0);
    const status = JSON.parse(
      await readFile(
        rolePathIn(process.env, P2P_ROLES.SELLER, ROLE_FILES.status),
        'utf8',
      ),
    );
    assert.equal(status.transportMode, 'https');
    assert.equal(
      status.configuredTransportMode,
      mode === 'both' ? 'both' : undefined,
    );
    assert.equal(status.offerTicket, undefined);
    await buyerConfig(roles.seller.owner!, roles.seller.nodeId);
    const start = () =>
      startBuyer({
        port: 0,
        meter: async () => paidAcceptanceMeter,
        observeSettlement: finance.observeSettlement,
        observeChannel: finance.observeChannel,
        pool: finance.pool,
      });
    const buyer = await start();
    try {
      const client = await buyerClient({ buyer: () => buyer }, request);
      for (let turn = 0; turn < 2; turn++) {
        const reply = await client.ask();
        assert.equal(reply.status, 200);
        assert.ok(await reply.json());
      }
      assert.equal(engine.attempts(), 2);
      assert.deepEqual(finance.calls, ['deposit']);
      assert.ok(connections > 1);
    } finally {
      await buyer.close();
    }
  } finally {
    await seller.stop();
  }
}

for (const mode of ['https', 'both'] as const) {
  void test(
    'the buyer API uses signed login and direct HTTPS without native Iroh with seller mode ' +
      mode,
    (t) =>
      withHome(async (home) => {
        const env = { ...process.env };
        const cwd = process.cwd();
        const request = globalThis.fetch;
        const hooks = registerHooks({
          resolve(name, context, next) {
            if (name === '@number0/iroh')
              throw new Error('Unexpected Iroh dependency');
            return next(name, context);
          },
        });
        try {
          process.chdir(home);
          process.env.GYBLOS_HOME = join(home, 'product');
          process.env.GYBLOS_LAB_HOME = join(home, 'lab');
          if (mode === 'https') {
            process.env.GYBLOS_BUYER_TRANSPORT = 'https';
            process.env.GYBLOS_RELAY_TOKEN = 'short';
          } else delete process.env.GYBLOS_BUYER_TRANSPORT;
          delete process.env.GYBLOS_BUYER_RELAY_ONLY;
          delete process.env.GYBLOS_RELAY_ONLY;
          await run(t, home, mode);
        } finally {
          t.mock.restoreAll();
          syncBuiltinESMExports();
          hooks.deregister();
          globalThis.fetch = request;
          process.chdir(cwd);
          process.env = env;
        }
      }),
  );
}
