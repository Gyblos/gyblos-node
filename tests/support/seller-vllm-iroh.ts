import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { MAINNET_USDC } from '@gyblos/config';
import { receiptNativeBinding } from '@gyblos/lab-harness/acceptance/receipt-native';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import { setupRole } from '@gyblos/node/roles';
import { MODEL_IDS, P2P_ROLES } from '@gyblos/protocol/constants';

import { batchDeferred } from './batch-deferred';
import {
  chunk,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  listing,
  startFakeOpenAi,
  usage,
} from './fake-openai';
import { run } from './init-fixture';

export const VLLM_QUESTION = 'synthetic streaming question';

async function vllm(upstream: string) {
  const release = batchDeferred<void>();
  const frames = (value: string) =>
    value.replaceAll(FAKE_OPENAI_MODEL, upstream);
  const engine = await startFakeOpenAi(
    (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (!engine.seen.at(-1)!.body.includes(VLLM_QUESTION)) {
        response.end(frames(chunk('ok') + finish() + usage() + DONE));
        return;
      }
      response.write(frames(chunk('first ')));
      void release.promise.then(() => {
        response.end(frames(chunk('second') + finish() + usage(11, 7) + DONE));
      });
    },
    listing([upstream]),
  );
  return {
    ...engine,
    release: release.resolve,
    questions: () =>
      engine.seen.filter((seen) => seen.body.includes(VLLM_QUESTION)),
  };
}

async function configure(directory: string, base: string, upstream: string) {
  const init = await run(directory, [
    '--engine',
    'openai',
    '--url',
    base,
    '--model',
    MODEL_IDS.QWEN3_6_35B_A3B,
    '--upstream-model',
    upstream,
    '--context-tokens',
    '65536',
    '--api-key-env',
    'none',
    '--daily-cap',
    '200000',
    '--per-buyer-cap',
    '50000',
    '--no-publish',
  ]);
  assert.equal(init.code, 0);
  const path = join(directory, 'config.toml');
  const toml = await readFile(path, 'utf8');
  const tuned = toml.replace(
    /^(engine = .*?) }$/m,
    '$1, thinking = "chat_template" }',
  );
  assert.ok(tuned !== toml);
  await writeFile(path, tuned + '\n[limits]\nmax_concurrent_requests = 1\n');
  return path;
}

export async function startVllmSeller(t: TestContext, upstream: string) {
  const workspace = await createAcceptanceWorkspace();
  const engine = await vllm(upstream);
  const binding = receiptNativeBinding({
    calls: () => engine.questions().length,
  });
  const node = createNode({
    bind: binding.bind,
    engineWaiting: () => assert.fail('vLLM warmup failed'),
  });
  const cwd = process.cwd();
  const original = process.env;
  t.after(async () => {
    engine.release();
    try {
      await node.stop();
    } finally {
      process.env = original;
      process.chdir(cwd);
      await Promise.all([engine.close(), binding.close(), workspace.close()]);
    }
  });
  process.chdir(workspace.root);
  process.env = {
    ...workspace.environment,
    GYBLOS_RPC_URL: 'http://127.0.0.1:9',
    GYBLOS_RELAY_ONLY: '0',
  };
  const send = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      assert.ok(
        url === engine.base + '/models' ||
          url === engine.base + '/chat/completions',
      );
      return send(input, init);
    },
  );
  process.env.GYBLOS_CONFIG = await configure(
    workspace.root,
    engine.base,
    upstream,
  );
  const role = await setupRole({
    role: P2P_ROLES.SELLER,
    mint: MAINNET_USDC,
  });
  assert.ok(role.role === P2P_ROLES.SELLER);
  await node.start();
  const seller = {
    owner: role.owner,
    nodeId: role.nodeId,
    directAddresses: binding.directAddresses(),
  };
  return { seller, engine, node, environment: workspace.environment };
}
