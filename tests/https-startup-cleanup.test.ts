import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';

import {
  DEVNET_USDC,
  FILE_MODES,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { parseNodeConfig } from '@gyblos/node/node-config';
import { setupRole } from '@gyblos/node/roles';
import { sellerSettings } from '@gyblos/node/seller-settings';
import { bindSellerEndpoint } from '@gyblos/node/seller-transport';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { batchDeferred } from './support/batch-deferred';
import { freePort } from './support/coding-agents/loopback';
import { HTTPS_TEST_ORIGIN, peerCredentials } from './support/https-peer';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { BASE, FREE_SELLER_OFFER } from './support/node-config-fixtures';

void test(
  'T02 dual startup waits for both listeners before reporting a cleanup error',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const workspace = await createAcceptanceWorkspace();
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(workspace.close);
    t.mock.property(process, 'env', {
      ...workspace.environment,
      PATH: process.env.PATH,
      GYBLOS_RPC_URL: 'http://127.0.0.1:9',
    });
    const seller = await setupRole({
      role: P2P_ROLES.SELLER,
      mint: DEVNET_USDC,
    });
    assert.equal(seller.role, P2P_ROLES.SELLER);
    const pair = await peerCredentials(workspace.root);
    for (const [name, data] of [
      [ROLE_FILES.tlsCert, pair.cert],
      [ROLE_FILES.tlsKey, pair.key],
    ] as const) {
      await writeFile(rolePathIn(process.env, P2P_ROLES.SELLER, name), data, {
        mode: FILE_MODES.privateFile,
      });
    }
    const config = parseNodeConfig(
      BASE +
        FREE_SELLER_OFFER +
        [
          '[transport]',
          'mode = "both"',
          'https_origin = "' + HTTPS_TEST_ORIGIN + '"',
          'https_bind = "127.0.0.1:' + (await freePort()) + '"',
          '',
        ].join('\n'),
    );
    assert.ok(config.ok);
    const { receiptNativeBinding } =
      await import('@gyblos/lab-harness/acceptance/receipt-native');
    const binding = receiptNativeBinding({ calls: () => 0 });
    const network = await bindSellerEndpoint(
      sellerSettings(config.config, {}),
      seller.nodeId,
      false,
      binding.bind,
      () => {},
    );
    cleanup.defer(() => network.serving.close());
    const [a, b] = network.endpoints;
    assert.ok(a && b);
    const gate = batchDeferred<void>();
    const failure = Error('synthetic cleanup');
    const first = t.mock.method(a, 'close', async () => {
      throw failure;
    });
    cleanup.defer(() => first.mock.restore());
    const second = t.mock.method(b, 'close', () => gate.promise);
    cleanup.defer(() => second.mock.restore());
    let settled = false;
    const closing = assert
      .rejects(network.serving.close(), (error: unknown) => error === failure)
      .finally(() => {
        settled = true;
      });
    try {
      await setImmediate();
      assert.equal(first.mock.callCount(), 1);
      assert.equal(second.mock.callCount(), 1);
      assert.equal(settled, false);
    } finally {
      gate.resolve();
      await closing;
    }
  },
);
