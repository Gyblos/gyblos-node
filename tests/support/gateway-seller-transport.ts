import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import http2, { type SecureClientSessionOptions } from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import {
  FILE_MODES,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
  ROUTES,
} from '@gyblos/config';
import { BUYER_AUTH_KEYS } from '@gyblos/config/buyer-auth';
import { MODEL } from '@gyblos/engine-ollama/model';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { receiptNativeBinding } from '@gyblos/lab-harness/acceptance/receipt-native';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { setupRole } from '@gyblos/node/roles';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';

import { cliE2eChain } from './cli-e2e-chain';
import { CLI_E2E } from './cli-e2e-constants';
import { freePort } from './coding-agents/loopback';
import { startFakeOllama } from './fake-ollama';
import {
  chunk,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  listing,
  startFakeOpenAi,
  usage,
} from './fake-openai';
import { HTTPS_TEST_ORIGIN, peerCredentials } from './https-peer';
import { paidAcceptanceMeter } from './paid-acceptance-engine';

export type Mode = 'https' | 'iroh' | 'both';
export type Engine = 'openai' | 'ollama';

async function upstream(clean: AsyncDisposableStack, engine: Engine) {
  if (engine === 'ollama') {
    const server = await startFakeOllama();
    clean.defer(server.close);
    return {
      modelId: MODEL_IDS.QWEN3_0_6B,
      quantization: MODEL.quantization,
      config: 'kind = "ollama", url = "' + server.url + '"',
      generations: () =>
        server.paths.filter((path) => path === ROUTES.ollamaGenerate).length,
      answer: 'OK',
    };
  }
  const name = 'Qwen/Qwen3.6-35B-A3B';
  const data = (chunk('answer') + finish() + usage(11, 7) + DONE).replaceAll(
    FAKE_OPENAI_MODEL,
    name,
  );
  const server = await startFakeOpenAi(
    (res) =>
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(data),
    listing([name]),
  );
  clean.defer(server.close);
  return {
    modelId: MODEL_IDS.QWEN3_6_35B_A3B,
    quantization: null,
    config:
      'kind = "openai", url = "' +
      server.base +
      '", upstream_model = "' +
      name +
      '", context_tokens = 65536, thinking = "chat_template"',
    generations: () =>
      server.seen.filter((item) => item.url === '/v1/chat/completions').length,
    answer: 'answer',
  };
}

async function transport(t: TestContext, root: string, mode: Mode) {
  const settings = ['[transport]', 'mode = "' + mode + '"'];
  let connections = 0;
  if (mode !== 'iroh') {
    const port = await freePort();
    const pair = await peerCredentials(root);
    for (const [name, bytes] of [
      [ROLE_FILES.tlsCert, pair.cert],
      [ROLE_FILES.tlsKey, pair.key],
    ] as const)
      await writeFile(rolePathIn(process.env, P2P_ROLES.SELLER, name), bytes, {
        mode: FILE_MODES.privateFile,
      });
    settings.push(
      'https_origin = "' + HTTPS_TEST_ORIGIN + '"',
      'https_bind = "127.0.0.1:' + port + '"',
    );
    const original = http2.connect;
    t.mock.method(
      http2,
      'connect',
      (origin: string, options: SecureClientSessionOptions) => {
        assert.equal(origin, HTTPS_TEST_ORIGIN);
        assert.equal(options.rejectUnauthorized, true);
        connections++;
        return original('https://127.0.0.1:' + port, {
          ...options,
          ca: pair.cert,
        });
      },
    );
    syncBuiltinESMExports();
  }
  return { settings, connections: () => connections };
}

export async function sellerTransport(
  t: TestContext,
  mode: Mode,
  engine: Engine,
) {
  const clean = new AsyncDisposableStack();
  t.after(() => clean.disposeAsync());
  const workspace = await createAcceptanceWorkspace();
  clean.defer(workspace.close);
  const cwd = process.cwd();
  process.chdir(workspace.root);
  clean.defer(() => process.chdir(cwd));
  const chain = await cliE2eChain();
  clean.defer(chain.close);
  const path = join(workspace.root, 'config.toml');
  t.mock.property(process, 'env', {
    ...workspace.environment,
    PATH: process.env.PATH,
    GYBLOS_CONFIG: path,
    GYBLOS_RPC_URL: chain.url,
    ...(mode !== 'https' && { GYBLOS_RELAY_ONLY: '0' }),
    GYBLOS_BUYER_TRANSPORT: mode === 'both' ? 'auto' : mode,
  });
  const previous = Object.getOwnPropertyDescriptor(BUYER_AUTH_KEYS, 0);
  assert.ok(previous);
  clean.defer(() => {
    Object.defineProperty(BUYER_AUTH_KEYS, 0, previous);
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const send = globalThis.fetch;
  t.mock.method(
    globalThis,
    'fetch',
    (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      assert.equal(url.hostname, '127.0.0.1');
      return send(input, init);
    },
  );
  const model = await upstream(clean, engine);
  const role = await setupRole({ role: P2P_ROLES.SELLER, mint: MAINNET_USDC });
  const buyer = await setupRole({ role: P2P_ROLES.BUYER, mint: MAINNET_USDC });
  assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
  assert.ok(buyer.role === P2P_ROLES.BUYER);
  await signInAcceptanceBuyer();
  await chain.fund(role.facilitator, CLI_E2E.sellerLamports, 0n);
  await chain.fund(buyer.buyer, CLI_E2E.buyerLamports, CLI_E2E.buyerTokens);
  const peer = await transport(t, workspace.root, mode);
  await writeFile(
    path,
    [
      'version = 1',
      '[node]',
      'network = "mainnet"',
      '[discovery]',
      'publish = false',
      '[[offers]]',
      'model = "' + model.modelId + '"',
      'reasoning = ["off"]',
      'engine = { ' + model.config + ' }',
      'price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }',
      '[limits]',
      'max_concurrent_requests = 1',
      ...peer.settings,
      '',
    ].join('\n'),
    { mode: FILE_MODES.privateFile },
  );
  const binding = receiptNativeBinding({ calls: model.generations });
  clean.defer(binding.close);
  const node = createNode({
    bind: binding.bind,
    engineWaiting: (code) => assert.fail('Local engine refused: ' + code),
    createEngine(offer, deps) {
      const engine = createSellerEngine(offer, deps);
      if (engine.metering.mode === CONTROL_METERING_MODES.RECOUNTED)
        engine.metering.tokenizer = async () => paidAcceptanceMeter;
      return engine;
    },
  });
  clean.defer(() => node.stop());
  await node.start();
  const initial = model.generations();
  const setupTransactions = chain.sent().length;
  return {
    clean,
    model,
    bind: binding.bind,
    target: {
      nodeId: role.nodeId,
      owner: role.owner,
      relayUrl: null,
      manualTrust: true,
      directAddresses: mode === 'https' ? [] : binding.directAddresses(),
      ...(mode !== 'iroh' && { httpsOrigin: HTTPS_TEST_ORIGIN }),
      ...(mode === 'both' && { irohAvailable: true }),
    },
    sent: () => chain.sent().length - setupTransactions,
    generationCount: () => model.generations() - initial,
    verifyTransport() {
      assert.deepEqual(chain.errors(), []);
      assert.equal(binding.controlDials() > 0, mode !== 'https');
      assert.equal(peer.connections() > 0, mode === 'https');
    },
  };
}
