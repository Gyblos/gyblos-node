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
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MODEL } from '@gyblos/engine-ollama/model';
import type { OpenAiThinkingSwitch } from '@gyblos/engine-openai/constants';
import { buyerIdentity } from '@gyblos/gateway/host';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { createNode } from '@gyblos/node';
import type { SellerTransportMode as Mode } from '@gyblos/node/constants';
import type { EngineReadinessPolicy } from '@gyblos/node/engine-factory';
import { createSellerEngine } from '@gyblos/node/engine-registry';
import { setupRole } from '@gyblos/node/roles';
import {
  CONTROL_METERING_MODES,
  MODEL_IDS,
  P2P_ROLES,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer, EngineInput } from '@gyblos/protocol/engine';

import { blockTestMeter } from './batch-block-product';
import { cliE2eChain } from './cli-e2e-chain';
import { CLI_E2E } from './cli-e2e-constants';
import { freePort } from './coding-agents/loopback';
import { startFakeOllama } from './fake-ollama';
import * as openai from './fake-openai';
import { sampleChat } from './gateway';
import { freeIndex, verifyIdentity } from './gateway-free-transport';
import { HTTPS_TEST_ORIGIN, peerCredentials } from './https-peer';
import { waitFor } from './native-runtime';
import { paidAcceptanceMeter } from './paid-acceptance-engine';
import { installQwenTokenizer } from './qwen36-fixture';

export type { Mode };
export type Engine = 'openai' | 'ollama';

export function readinessGeneration(
  request: EngineInput,
  warmup: EngineReadinessPolicy['warmup'],
) {
  return (
    warmup !== null &&
    request.signal !== undefined &&
    request.prompt === warmup.prompt &&
    request.maxTokens === warmup.maxTokens &&
    Object.keys(request).every(
      (key) => key === 'prompt' || key === 'maxTokens' || key === 'signal',
    )
  );
}

export interface ConcurrentOffer {
  width: number;
  enter(): Promise<void>;
}

export interface LocalEngine {
  base: string;
  served: string;
  thinking?: OpenAiThinkingSwitch;
  contextTokens: number;
  maxOutputTokens?: number;
  buyerMeter: ChatTokenizer;
  sellerMeter: ChatTokenizer;
}

function localModel(
  kind: Engine,
  local: LocalEngine,
  generations: () => number,
) {
  const url = new URL(local.base);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.protocol, 'http:');
  const config = [
    'kind = "' + kind + '"',
    'url = "' + local.base + '"',
    'context_tokens = ' + local.contextTokens,
    ...(kind === 'ollama'
      ? []
      : [
          'upstream_model = "' + local.served + '"',
          ...(local.thinking ? ['thinking = "' + local.thinking + '"'] : []),
        ]),
  ];
  return {
    modelId: MODEL_IDS.QWEN3_0_6B,
    quantization: kind === 'ollama' ? MODEL.quantization : null,
    config: config.join(', '),
    generations,
    answer: '',
  };
}

async function upstream(
  clean: AsyncDisposableStack,
  engine: Engine,
  pause?: Promise<void>,
) {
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
  await installQwenTokenizer(process.env);
  const name = 'Qwen/Qwen3.6-35B-A3B';
  const frames = (data: string) =>
    data.replaceAll(openai.FAKE_OPENAI_MODEL, name);
  const end = frames(openai.finish() + openai.usage(11, 7) + openai.DONE);
  const server = await openai.startFakeOpenAi(
    (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(frames(openai.chunk('answer')));
      if (
        pause &&
        server.seen.at(-1)?.body.includes(sampleChat.messages[0]!.content)
      ) {
        void pause.then(() =>
          res.end(frames(openai.chunk('second fragment')) + end),
        );
      } else res.end(end);
    },
    openai.listing([name]),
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
  pricing: 'free' | 'paid' = 'paid',
  pause?: Promise<void>,
  local?: LocalEngine,
  concurrent?: ConcurrentOffer,
) {
  const clean = new AsyncDisposableStack();
  t.after(() => clean.disposeAsync());
  const workspace = await createAcceptanceWorkspace();
  clean.defer(workspace.close);
  const cwd = process.cwd();
  process.chdir(workspace.root);
  clean.defer(() => process.chdir(cwd));
  const free = pricing === 'free';
  const chain = free ? undefined : await cliE2eChain();
  if (chain) clean.defer(chain.close);
  const index = free ? freeIndex() : undefined;
  const useHttps = mode === 'https' || (mode === 'both' && free);
  const path = join(workspace.root, 'config.toml');
  t.mock.property(process, 'env', {
    ...workspace.environment,
    PATH: process.env.PATH,
    GYBLOS_CONFIG: path,
    ...(free && { GYBLOS_HOME: join(workspace.root, 'gateway') }),
    GYBLOS_RPC_URL: chain?.url ?? 'http://127.0.0.1:9',
    ...(mode !== 'https' && { GYBLOS_RELAY_ONLY: '0' }),
    GYBLOS_BUYER_TRANSPORT: useHttps
      ? 'https'
      : mode === 'both'
        ? 'auto'
        : mode,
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
      if (
        index &&
        (url.origin ===
          new URL(solanaChain(SOLANA_NETWORKS.MAINNET).discoveryUrl).origin ||
          (url.origin === 'http://127.0.0.1:9' &&
            url.pathname.startsWith('/v1/')))
      ) {
        return index.fetch(new Request(input, init));
      }
      assert.equal(url.hostname, '127.0.0.1');
      return send(input, init);
    },
  );
  if (free) await buyerIdentity('42', SOLANA_NETWORKS.MAINNET);
  let calls = 0;
  const model = local
    ? localModel(engine, local, () => calls)
    : await upstream(clean, engine, pause);
  const role = await setupRole({ role: P2P_ROLES.SELLER, mint: MAINNET_USDC });
  assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
  index?.allow(role.nodeId);
  const registry = index ? await verifyIdentity(clean, role) : undefined;
  if (chain) {
    const buyer = await setupRole({
      role: P2P_ROLES.BUYER,
      mint: MAINNET_USDC,
    });
    assert.ok(buyer.role === P2P_ROLES.BUYER);
    await chain.fund(role.facilitator, CLI_E2E.sellerLamports, 0n);
    await chain.fund(buyer.buyer, CLI_E2E.buyerLamports, CLI_E2E.buyerTokens);
  }
  await signInAcceptanceBuyer();
  const peer = await transport(t, workspace.root, mode);
  await writeFile(
    path,
    [
      'version = 1',
      '[node]',
      'network = "mainnet"',
      '[discovery]',
      ...(index
        ? ['publish = true', 'url = "http://127.0.0.1:9/v1"']
        : ['publish = false']),
      '[[offers]]',
      'model = "' + model.modelId + '"',
      'reasoning = ["off"]',
      'engine = { ' + model.config + ' }',
      free
        ? 'free = { daily_token_cap = 10000, per_buyer_cap = 1000 }'
        : 'price = { input_per_mtok = "1", output_per_mtok = "2", currency = "USDC" }',
      ...(concurrent ? ['max_concurrent_requests = ' + concurrent.width] : []),
      '[limits]',
      ...(concurrent ? ['session_window = ' + concurrent.width] : []),
      ...(concurrent ? [] : ['max_concurrent_requests = 1']),
      ...peer.settings,
      '',
    ].join('\n'),
    { mode: FILE_MODES.privateFile },
  );
  const binding =
    mode === 'https'
      ? undefined
      : (
          await import('@gyblos/lab-harness/acceptance/receipt-native')
        ).receiptNativeBinding({ calls: model.generations });
  if (binding) clean.defer(binding.close);
  const bind =
    binding?.bind ?? (async () => assert.fail('Unexpected Iroh binding'));
  const meter = concurrent ? blockTestMeter : paidAcceptanceMeter;
  let serving = false;
  let probes = 0;
  const node = createNode({
    bind,
    engineWaiting: (code) => assert.fail('Local engine refused: ' + code),
    createEngine(offer, deps) {
      const engine = createSellerEngine(offer, deps);
      if (engine.readiness.localResources)
        engine.readiness = { ...engine.readiness, localResources: false };
      if (
        model.modelId === MODEL_IDS.QWEN3_0_6B &&
        engine.metering.mode === CONTROL_METERING_MODES.RECOUNTED
      )
        engine.metering.tokenizer = async () => local?.sellerMeter ?? meter;
      if (local || concurrent) {
        const generate = engine.engine.generate.bind(engine.engine);
        engine.engine.generate = async (request) => {
          calls++;
          if (
            serving &&
            local &&
            readinessGeneration(request, engine.readiness.warmup)
          )
            probes++;
          else if (serving && concurrent) await concurrent.enter();
          return generate(request);
        };
      }
      return engine;
    },
  });
  clean.defer(() => node.stop());
  await node.start();
  serving = true;
  const initial = model.generations();
  const setupTransactions = chain?.sent().length ?? 0;
  if (index) {
    await waitFor(
      () =>
        node.health().publication?.status === 'running' ||
        Boolean(node.health().publication?.failures),
      15000,
      'signed listing',
    );
    assert.equal(
      node.health().publication?.status,
      'running',
      node.health().publication?.lastError ?? '',
    );
  }
  return {
    clean,
    model,
    meter: local?.buyerMeter ?? meter,
    node,
    bind,
    closeIroh: binding?.close,
    target: {
      nodeId: role.nodeId,
      owner: role.owner,
      relayUrl: null,
      manualTrust: true,
      directAddresses: binding?.directAddresses() ?? [],
      ...(mode !== 'iroh' && { httpsOrigin: HTTPS_TEST_ORIGIN }),
      ...(mode === 'both' && { irohAvailable: true }),
    },
    sent: () => (chain?.sent().length ?? 0) - setupTransactions,
    generationCount: () => model.generations() - initial - probes,
    readinessCount: () => probes,
    verifyTransport() {
      if (chain) assert.deepEqual(chain.errors(), []);
      if (index) assert.ok(index.reads() > 0);
      if (registry) {
        assert.ok(registry.counts().reads > 0);
        assert.equal(registry.counts().forbidden, 0);
      }
      assert.equal(Boolean(binding?.controlDials()), !useHttps);
      assert.equal(peer.connections() > 0, useHttps);
    },
  };
}
