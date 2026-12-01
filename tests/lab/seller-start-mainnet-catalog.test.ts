import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  ENVIRONMENT_SWITCH,
  FILE_MODES,
  HOME_ENVIRONMENT,
  HTTP_STATUS,
  NODE_ENVIRONMENT,
} from '@gyblos/config';
import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { DISCOVERY_PATHS } from '@gyblos/discovery-http/constants';
import { receiptNativeBinding } from '@gyblos/lab-harness/acceptance/receipt-native';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import { setupRole } from '@gyblos/node/roles';
import {
  OFFER_PRICING_KINDS,
  P2P_ROLES,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { verifyPublicV2 } from '@gyblos/protocol/public-v2';

import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { paidSellerConfiguration } from '../support/paid-acceptance-config';
import { paidAcceptanceEngine } from '../support/paid-acceptance-engine';

const MAINNET = SOLANA_CHAINS.mainnet;
const ENVIRONMENT = [
  HOME_ENVIRONMENT.product,
  HOME_ENVIRONMENT.lab,
  NODE_ENVIRONMENT.config,
  NODE_ENVIRONMENT.relayOnly,
  NODE_ENVIRONMENT.rpcUrl,
] as const;

void test(
  'a mainnet seller publishes a catalog signed for the mainnet network',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const workspace = await createAcceptanceWorkspace();
    const previous = ENVIRONMENT.map((key) => [key, process.env[key]] as const);
    const cwd = process.cwd();
    const originalFetch = globalThis.fetch;
    const engine = paidAcceptanceEngine();
    const binding = receiptNativeBinding({ calls: engine.attempts });
    let seller: ReturnType<typeof createNode> | undefined;
    t.after(async () => {
      try {
        await seller?.stop();
      } finally {
        try {
          await binding.close();
        } finally {
          globalThis.fetch = originalFetch;
          process.chdir(cwd);
          for (const [key, value] of previous)
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          await workspace.close();
        }
      }
    });
    const configPath = join(workspace.root, 'config.toml');
    process.chdir(workspace.root);
    Object.assign(process.env, workspace.environment);
    process.env[NODE_ENVIRONMENT.config] = configPath;
    process.env[NODE_ENVIRONMENT.relayOnly] = ENVIRONMENT_SWITCH.off;
    process.env[NODE_ENVIRONMENT.rpcUrl] = 'http://127.0.0.1:9';
    const catalogs: SignedPublicV2[] = [];
    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname.endsWith(DISCOVERY_PATHS.records)) {
        const body: { record: SignedPublicV2 } = JSON.parse(
          await request.text(),
        );
        if (body.record.record.kind === PUBLIC_RECORD_KINDS.CATALOG)
          catalogs.push(body.record);
      }
      return new Response(null, { status: HTTP_STATUS.serviceUnavailable });
    };
    const role = await setupRole({
      role: P2P_ROLES.SELLER,
      mint: MAINNET.usdc,
    });
    assert.ok(role.role === P2P_ROLES.SELLER);
    await paidSellerConfiguration(OFFER_PRICING_KINDS.FREE);
    const config = await readFile(configPath, 'utf8');
    await writeFile(
      configPath,
      config.replace('network = "devnet"', 'network = "mainnet"'),
      { mode: FILE_MODES.privateFile },
    );
    seller = createNode({
      bind: binding.bind,
      createEngine: () => engine.create(),
    });
    await seller.start();
    for (let tries = 0; catalogs.length === 0 && tries < 200; tries++)
      await delay(50);
    const [signed] = catalogs;
    assert.ok(signed, 'the seller published no catalog');
    const catalog = await verifyPublicV2(signed, {
      owner: role.owner,
      nodeId: role.nodeId,
      now: Date.now(),
    });
    assert.ok(catalog.kind === PUBLIC_RECORD_KINDS.CATALOG);
    assert.ok(catalog.models.length > 0);
    for (const model of catalog.models) {
      assert.equal(model.pricing.network, MAINNET.caip2);
      assert.equal(model.pricing.asset, MAINNET.usdc);
    }
    assert.equal(engine.attempts(), 0);
  },
);
