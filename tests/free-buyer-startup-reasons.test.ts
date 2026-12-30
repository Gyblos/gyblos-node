// Each buyer:free startup refusal reports its own static reason, so a broken state file is never blamed
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { signInAcceptanceBuyer } from '@gyblos/lab-harness/acceptance/buyer-session';
import type { bindEndpoint } from '@gyblos/transport-iroh/endpoint';

import { writeBuyerConfig } from './support/buyer-config';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const SELECTION = {
  request: {
    selection: { modelId: 'qwen3-0.6b', variant: null, quantization: 'Q4_K_M' },
    reasoning: 'off',
    lowestReasoning: null,
    network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
    asset: MINT,
    maxTokens: 64,
    maxAtomic: '0',
    priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    minimumBadge: 'declared-usage',
    retention: ['none'],
  },
  sellers: [
    {
      owner: '4NxTufBox2MsDggn9yF2vEZ6TE55ZkcgoEY5Kuv1oRTP',
      nodeId:
        '5482bad2e0f534be4d92525ff99953bc146531e1696d43e92289f246ef0bd738',
      relayUrl: null,
      directAddresses: [],
    },
  ],
};

type Bound = Awaited<ReturnType<typeof bindEndpoint>>;
const fakeBind =
  (nodeId: string): typeof bindEndpoint =>
  async () =>
    ({
      id: () => ({ toString: () => nodeId }),
      close: async () => undefined,
    }) as unknown as Bound;

void test('buyer:free names state, role, key, reasoning and port failures separately', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-free-reasons-'));
  process.env.GYBLOS_HOME = home;
  const buyer = join(home, 'buyer');
  const { startFreeBuyer } = await import('@gyblos/buyer/free-startup');
  const { startupMessage, startupReason } =
    await import('@gyblos/node-app/buyer-free-main');
  const reason = async (options: Parameters<typeof startFreeBuyer>[0] = {}) => {
    try {
      const host = await startFreeBuyer(options);
      await host.close();
      return 'STARTED';
    } catch (error) {
      assert.equal(startupMessage(error).includes(home), false);
      return startupReason(error);
    }
  };
  const occupied = createServer();
  try {
    const setup = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/node/src/bin.ts',
        'setup',
        '--role',
        'buyer',
        '--mint',
        MINT,
      ],
      {
        cwd: REPOSITORY_ROOT,
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          GYBLOS_HOME: home,
        },
        encoding: 'utf8',
      },
    );
    assert.equal(setup.status, 0, setup.stderr);
    const role = await readFile(join(buyer, 'role.json'), 'utf8');
    const { nodeId } = JSON.parse(role) as { nodeId: string };
    await signInAcceptanceBuyer();
    const selection = join(buyer, 'config.toml');
    const write = (value: unknown) => writeBuyerConfig(selection, value);

    await write(SELECTION);
    const environment = process.env;
    try {
      process.env = {
        ...environment,
        GYBLOS_BUYER_TRANSPORT: 'auto',
        GYBLOS_RELAY_TOKEN: 'short',
      };
      assert.equal(await reason({ port: 0 }), 'INVALID_RELAY_TOKEN_LENGTH');
      process.env = {
        ...environment,
        GYBLOS_BUYER_TRANSPORT: 'auto',
        GYBLOS_RELAYS: 'not a URL',
      };
      assert.equal(await reason({ port: 0 }), 'INVALID_RELAY_URLS');
    } finally {
      process.env = environment;
    }

    await writeFile(join(buyer, 'selection-stats.json'), '{"rows":');
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'SELECTION_STATS_INVALID',
    );
    await unlink(join(buyer, 'selection-stats.json'));

    await write({ ...SELECTION, discovery: {} });
    await writeFile(join(buyer, 'discovery-state-v2.json'), 'not json', {
      mode: 0o600,
    });
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'DISCOVERY_STATE_UNAVAILABLE',
    );
    await unlink(join(buyer, 'discovery-state-v2.json'));

    await write({
      ...SELECTION,
      request: { ...SELECTION.request, reasoning: 'high' },
    });
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'SELECTION_REASONING_UNSUPPORTED',
    );

    await write(SELECTION);
    assert.equal(
      await reason({ bind: fakeBind('ff'.repeat(32)) }),
      'BUYER_NODE_KEY_MISMATCH',
    );

    const hidden = join(buyer, 'hidden-values.txt');
    await writeFile(hidden, 'tiny\n', { mode: 0o600 });
    assert.equal(
      await reason({ bind: fakeBind(nodeId), port: 0 }),
      'BUYER_HIDDEN_VALUES_INVALID',
    );
    await writeFile(hidden, 'a declared value\n');

    await new Promise<void>((resolve) =>
      occupied.listen(0, '127.0.0.1', resolve),
    );
    const port = (occupied.address() as { port: number }).port;
    assert.equal(
      await reason({ bind: fakeBind(nodeId), port }),
      'BUYER_PORT_IN_USE',
    );

    const host = await startFreeBuyer({ bind: fakeBind(nodeId), port: 0 });
    try {
      const models = new URL('/v1/models', host.url);
      for (const headers of [
        undefined,
        { authorization: 'Bearer incorrect' },
      ]) {
        const denied = await fetch(models, { headers });
        assert.equal(denied.status, 401);
        await denied.body?.cancel();
        const chat = await fetch(host.url, { method: 'POST', headers });
        assert.equal(chat.status, 401);
        await chat.body?.cancel();
      }
      const token = await readFile(join(buyer, 'api-token'), 'utf8');
      const allowed = await fetch(models, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(allowed.status, 200);
      await allowed.body?.cancel();
      const invalid = await host.chat.request(host.url, { method: 'POST' });
      assert.equal(invalid.status, 400);
      await invalid.body?.cancel();
    } finally {
      await host.close();
    }

    const key = await readFile(join(buyer, 'node.key'));
    await unlink(join(buyer, 'node.key'));
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'BUYER_NODE_KEY_MISMATCH',
    );
    await writeFile(join(buyer, 'node.key'), key, { mode: 0o600 });

    const [owner, authorizer, facilitator, payTo] = await Promise.all(
      Array.from(
        { length: 4 },
        async () => (await generateKeyPairSigner()).address,
      ),
    );
    const seller = {
      ...(JSON.parse(role) as Record<string, unknown>),
      role: 'seller',
      assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
      owner,
      authorizer,
      facilitator,
      payTo,
    };
    await writeFile(join(buyer, 'role.json'), JSON.stringify(seller));
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'BUYER_ROLE_NOT_BUYER',
    );

    await writeFile(join(buyer, 'role.json'), '{');
    assert.equal(
      await reason({ bind: fakeBind(nodeId) }),
      'BUYER_ROLE_INVALID',
    );
  } finally {
    occupied.close();
    delete process.env.GYBLOS_HOME;
    await rm(home, { recursive: true, force: true });
  }
});

void test('free startup reads the buyer config exactly once', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-free-snapshot-'));
  const previousHome = process.env.GYBLOS_HOME;
  const previousLab = process.env.GYBLOS_LAB_HOME;
  process.env.GYBLOS_HOME = join(home, 'product');
  process.env.GYBLOS_LAB_HOME = join(home, 'lab');
  let host:
    | Awaited<
        ReturnType<typeof import('@gyblos/buyer/free-startup').startFreeBuyer>
      >
    | undefined;
  try {
    const setup = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/node/src/bin.ts',
        'setup',
        '--role',
        'buyer',
        '--mint',
        MINT,
      ],
      {
        cwd: REPOSITORY_ROOT,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          TMPDIR: process.env.TMPDIR,
          GYBLOS_HOME: process.env.GYBLOS_HOME,
          GYBLOS_LAB_HOME: process.env.GYBLOS_LAB_HOME,
        },
      },
    );
    assert.equal(setup.status, 0, setup.stderr);
    const buyer = join(process.env.GYBLOS_HOME, 'buyer');
    const role: unknown = JSON.parse(
      await readFile(join(buyer, 'role.json'), 'utf8'),
    );
    assert.ok(
      role &&
        typeof role === 'object' &&
        'nodeId' in role &&
        typeof role.nodeId === 'string',
    );
    const selection = join(buyer, 'config.toml');
    await signInAcceptanceBuyer();
    await writeBuyerConfig(selection, SELECTION);
    const original = fs.open;
    let opens = 0;
    context.mock.method(
      fs,
      'open',
      async (...args: Parameters<typeof fs.open>) => {
        if (String(args[0]) === selection) opens++;
        return original(...args);
      },
    );
    syncBuiltinESMExports();
    const { startFreeBuyer } = await import('@gyblos/buyer/free-startup');
    host = await startFreeBuyer({ bind: fakeBind(role.nodeId), port: 0 });
    assert.equal(opens, 1);
  } finally {
    context.mock.restoreAll();
    syncBuiltinESMExports();
    await host?.close();
    if (previousHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previousHome;
    if (previousLab === undefined) delete process.env.GYBLOS_LAB_HOME;
    else process.env.GYBLOS_LAB_HOME = previousLab;
    await rm(home, { recursive: true, force: true });
  }
});
