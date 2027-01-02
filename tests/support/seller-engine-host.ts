import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import {
  FILE_MODES,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
  ROUTES,
} from '@gyblos/config';
import { receiptNativeBinding } from '@gyblos/lab-harness/acceptance/receipt-native';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import {
  SELLER_TRANSPORT_MODES,
  type SellerTransportMode,
} from '@gyblos/node/constants';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { setupRole } from '@gyblos/node/roles';
import {
  CONTROL_METERING_MODES,
  ENGINE_KINDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';

import { batchDeferred } from './batch-deferred';
import { freePort } from './coding-agents/loopback';
import {
  chunk,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  listing,
  startFakeOpenAi,
  usage,
} from './fake-openai';
import { HTTPS_TEST_ORIGIN, loopbackDial, peerCredentials } from './https-peer';
import { run } from './init-fixture';
import { paidAcceptanceMeter } from './paid-acceptance-engine';
import { installQwenTokenizer } from './qwen36-fixture';
import { ollamaServer } from './seller-engine-ollama';

export const ENGINE_QUESTION = 'synthetic streaming question';

interface SellerModel {
  kind: typeof ENGINE_KINDS.OLLAMA | typeof ENGINE_KINDS.OPENAI;
  model: string;
  upstream: string;
  context: number;
}

async function vllm(upstream: string) {
  const release = batchDeferred<void>();
  const frames = (value: string) =>
    value.replaceAll(FAKE_OPENAI_MODEL, upstream);
  const engine = await startFakeOpenAi(
    (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (!engine.seen.at(-1)!.body.includes(ENGINE_QUESTION)) {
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
      engine.seen.filter((seen) => seen.body.includes(ENGINE_QUESTION)),
  };
}

async function configure(
  directory: string,
  base: string,
  target: SellerModel,
  mode: SellerTransportMode,
  socket?: string,
) {
  const openai = target.kind === ENGINE_KINDS.OPENAI;
  const init = await run(directory, [
    '--engine',
    target.kind,
    '--url',
    base,
    '--model',
    target.model,
    ...(openai
      ? [
          '--upstream-model',
          target.upstream,
          '--context-tokens',
          String(target.context),
          '--api-key-env',
          'none',
        ]
      : []),
    '--daily-cap',
    '200000',
    '--per-buyer-cap',
    '50000',
    '--no-publish',
  ]);
  assert.equal(init.code, 0);
  const path = join(directory, 'config.toml');
  const toml = await readFile(path, 'utf8');
  const tuned = openai
    ? toml.replace(/^(engine = .*?) }$/m, '$1, thinking = "chat_template" }')
    : toml;
  if (openai) assert.ok(tuned !== toml);
  const transport = ['[transport]', `mode = "${mode}"`];
  if (socket)
    transport.push(
      `https_origin = "${HTTPS_TEST_ORIGIN}"`,
      `https_bind = "${socket}"`,
    );
  await writeFile(
    path,
    [tuned, '[limits]', 'max_concurrent_requests = 1', ...transport, ''].join(
      '\n',
    ),
  );
  return path;
}

export async function startEngineSeller(
  t: TestContext,
  target: SellerModel,
  mode: SellerTransportMode,
) {
  const workspace = await createAcceptanceWorkspace();
  let stop: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await stop?.();
    } finally {
      await workspace.close();
    }
  });
  const tls =
    mode === SELLER_TRANSPORT_MODES.IROH
      ? undefined
      : await peerCredentials(workspace.root);
  const socket = tls ? '127.0.0.1:' + (await freePort()) : undefined;
  const openai = target.kind === ENGINE_KINDS.OPENAI;
  if (openai) await installQwenTokenizer(workspace.environment);
  const engine = openai
    ? await vllm(target.upstream)
    : await ollamaServer(ENGINE_QUESTION);
  const binding = receiptNativeBinding({
    calls: () => engine.questions().length,
  });
  const node = createNode({
    bind: binding.bind,
    createEngine(offer, dependencies) {
      const prepared = createSellerEngine(offer, dependencies);
      const { readiness, metering } = prepared;
      assert.ok(readiness.warmup);
      return {
        ...prepared,
        readiness: { ...readiness, localResources: false },
        metering:
          !openai && metering.mode === CONTROL_METERING_MODES.RECOUNTED
            ? { ...metering, tokenizer: async () => paidAcceptanceMeter }
            : metering,
      };
    },
    engineWaiting: (code) =>
      assert.fail(`Synthetic engine warmup failed (${code})`),
  });
  const cwd = process.cwd();
  const original = process.env;
  stop = async () => {
    engine.release();
    try {
      await node.stop();
    } finally {
      process.env = original;
      process.chdir(cwd);
      await Promise.all([engine.close(), binding.close()]);
    }
  };
  process.chdir(workspace.root);
  process.env = {
    ...workspace.environment,
    GYBLOS_RPC_URL: 'http://127.0.0.1:9',
  };
  const send = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      assert.ok(
        url === engine.base + (openai ? '/models' : ROUTES.ollamaTags) ||
          url ===
            engine.base +
              (openai ? '/chat/completions' : ROUTES.ollamaGenerate),
      );
      return send(input, init);
    },
  );
  process.env.GYBLOS_CONFIG = await configure(
    workspace.root,
    engine.base,
    target,
    mode,
    socket,
  );
  const role = await setupRole({
    role: P2P_ROLES.SELLER,
    mint: MAINNET_USDC,
  });
  assert.ok(role.role === P2P_ROLES.SELLER);
  if (tls) {
    for (const [name, data] of [
      [ROLE_FILES.tlsKey, tls.key],
      [ROLE_FILES.tlsCert, tls.cert],
    ] as const)
      await writeFile(
        rolePathIn(workspace.environment, P2P_ROLES.SELLER, name),
        data,
        { mode: FILE_MODES.privateFile },
      );
  }
  await node.start();
  const seller = {
    owner: role.owner,
    nodeId: role.nodeId,
    relayUrl: null,
    directAddresses:
      mode === SELLER_TRANSPORT_MODES.HTTPS ? [] : binding.directAddresses(),
    httpsOrigin: tls ? HTTPS_TEST_ORIGIN : undefined,
    irohAvailable: mode === SELLER_TRANSPORT_MODES.BOTH,
  };
  const dial = socket && tls ? loopbackDial(socket, tls.cert) : undefined;
  return { seller, engine, node, environment: workspace.environment, dial };
}
