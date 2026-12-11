// Real desktop/buyer HTTP composition with temporary configuration files and synthetic key storage.
// No seller, engine, chain, external endpoint or real agent configuration is used.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import { USDC_API_ACTION } from '@gyblos/desktop/usdc-api-model';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { devnetClient } from './desktop-network';
import { SYNTHETIC_IDENTITY } from './personal-identity';

export async function desktopAgentFixture(
  options: {
    models?: () => Promise<Response>;
    inference?: boolean;
    sink?: DiagnosticSink;
  } = {},
) {
  const home = await mkdtemp(join(tmpdir(), 'gyb-desktop-agent-'));
  let stored: string | undefined;
  const scope = { network: DEVNET, mint: DEVNET_USDC, payer: '2'.repeat(32) };
  const keys = await createBuyerApiKeys({
    scope,
    files: {
      read: async () => stored,
      write: async (text) => {
        stored = text;
      },
    },
  });
  const selection = {
    modelId: 'synthetic-root',
    variant: null,
    quantization: null,
  };
  const models = [
    { id: 'synthetic-root', aliases: [], selection, maxTokens: 32 },
    {
      id: 'synthetic-other',
      aliases: ['other'],
      selection: { ...selection, modelId: 'synthetic-other' },
      maxTokens: 64,
    },
  ];
  let generations = 0;
  const token = 'synthetic-private-owner-token';
  const buyer = await startFreeBuyerHttp(
    async (_input, _signal, _delta, model, permission) => {
      generations++;
      if (!options.inference)
        return assert.fail('setup cannot execute inference');
      assert.ok(
        models.some(
          (entry) => entry.selection.modelId === model?.selection.modelId,
        ),
      );
      assert.ok(permission);
      await permission.reserve({
        maxAtomic: '0',
        requestId: `synthetic-${generations}`,
        requestDigest: 'a'.repeat(64),
        sellerNodeId: 'b'.repeat(64),
      });
      return {
        text: 'synthetic answer',
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    { selection, maxTokens: 32, models },
    {
      port: 0,
      token,
      apiKeys: keys,
      identity: SYNTHETIC_IDENTITY,
      desktopPolicy: { ...scope, maxAtomic: '0' },
    },
  );
  let modelCalls = 0;
  const client = devnetClient(
    new X402Budget({ read: async () => undefined, write: async () => {} }),
    (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === '/v1/models') {
        modelCalls++;
        assert.equal(init?.redirect, 'error');
        if (options.models) return options.models();
      }
      return fetch(input, init);
    },
  );
  await client.connect(buyer.url, token);
  const contents = {};
  const frame = {};
  const copied: string[] = [];
  const environment = {
    HOME: home,
    CODEX_HOME: join(home, 'codex'),
    PI_CODING_AGENT_DIR: join(home, 'pi'),
    XDG_CONFIG_HOME: join(home, 'config'),
  };
  const files = {
    home,
    environment,
    profile: join(home, 'gyblos profile'),
    ...(process.platform === 'win32'
      ? {
          powershell: join(
            process.env.SystemRoot ?? 'C:\\Windows',
            'System32',
            'WindowsPowerShell',
            'v1.0',
            'powershell.exe',
          ),
        }
      : {}),
  };
  const owner = { contents, mainFrame: () => frame, destroyed: () => false };
  const restart = () =>
    createUsdcApiHandlers(
      client,
      owner,
      (text) => copied.push(text),
      files,
      options.sink,
    );
  const host = restart();
  const event = { sender: contents, senderFrame: frame };
  const created = await host.run(event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: client.policy()?.policyId,
      name: 'Synthetic tools',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys[0]?.id;
  assert.ok(id);
  const run = (
    action: string,
    tool?: string,
    keyId = id,
    target: ReturnType<typeof restart> = host,
  ) =>
    target.run(event, [
      {
        action,
        id: keyId,
        policyId: client.policy()?.policyId,
        ...(tool ? { tool } : {}),
      },
    ]);
  return {
    host,
    restart,
    files,
    client,
    home,
    environment,
    copied,
    event,
    token,
    id,
    run,
    models,
    origin: new URL(buyer.url).origin,
    generations: () => generations,
    modelCalls: () => modelCalls,
    async close() {
      host.close();
      await client.close();
      await buyer.close();
      await keys.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

export const secretOf = async (
  f: Awaited<ReturnType<typeof desktopAgentFixture>>,
) => {
  const copied = await f.run(USDC_API_ACTION.COPY_KEY);
  assert.equal(copied.error, null);
  const secret = f.copied.at(-1);
  assert.match(secret ?? '', /^gyb_[A-Za-z0-9_-]{43}$/);
  return secret!;
};

export const createKey = async (
  f: Awaited<ReturnType<typeof desktopAgentFixture>>,
  name: string,
) => {
  const before = new Set(
    (await f.run(USDC_API_ACTION.STATUS)).snapshot?.keys.map((key) => key.id),
  );
  const created = await f.host.run(f.event, [
    {
      action: USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name,
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => !before.has(key.id))?.id;
  assert.ok(id);
  return id;
};
