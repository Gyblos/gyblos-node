import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { address } from '@solana/kit';

import { homeLayout, ROLE_KEY_FILES } from '@gyblos/config';
import { sellerProbeLayout } from '@gyblos/config/home-seller-probe';
import {
  EXECUTION_PROFILES,
  FREE_EXECUTION_CODES,
  P2P_ROLES,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
} from '@gyblos/seller-probe/constants';
import { probeTargets, type ProbeListing } from '@gyblos/seller-probe/plan';
import { readProbeQuestion } from '@gyblos/seller-probe/question';
import { freeQuote, runProbes } from '@gyblos/seller-probe/run';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { NATIVE_CAPABILITY } from './support/native-runtime';

const MINT = '2vXUXK2rJTPtb7Wx9em4W9FdgtfD6HTnFxZz5oirLVcH';
const CANARY = 'probe-question-canary-7f3a';
const FREE = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
const PAID = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '10' };

async function inHome(run: (home: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-seller-probe-'));
  try {
    await run(join(directory, 'home'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function model(
  modelId: string,
  pricing = FREE,
  reasoning: ReasoningLevel[] = [REASONING_LEVELS.OFF],
) {
  return { modelId, variant: null, quantization: 'q4', pricing, reasoning };
}

void test(
  'a wallet-free buyer role writes only the node key and the role file',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async () => {
    const { setupRole, loadRole } = await import('@gyblos/node/roles');
    const previous = process.env.GYBLOS_HOME;
    await inHome(async (home) => {
      process.env.GYBLOS_HOME = home;
      try {
        const role = await setupRole({
          role: P2P_ROLES.BUYER,
          mint: MINT,
          walletFree: true,
        });
        assert.equal(role.role, P2P_ROLES.BUYER);
        if (role.role !== P2P_ROLES.BUYER) return;
        address(role.buyer);
        const directory = homeLayout(process.env).roles.buyer;
        assert.deepEqual((await readdir(directory)).sort(), [
          'node.key',
          'role.json',
        ]);
        assert.deepEqual(await loadRole(P2P_ROLES.BUYER), role);
        await setupRole({
          role: P2P_ROLES.BUYER,
          mint: MINT,
          walletFree: true,
        });
        assert.ok(!(await readdir(directory)).includes(ROLE_KEY_FILES.buyer));
      } finally {
        if (previous === undefined) delete process.env.GYBLOS_HOME;
        else process.env.GYBLOS_HOME = previous;
      }
    });
  },
);

void test('a future-only profile does not take a free probe slot', () => {
  const catalog = {
    nodeId: 'b'.repeat(64),
    models: [
      { ...model('unsupported'), profiles: ['other-v1'] },
      {
        ...model('compatible'),
        profiles: ['other-v1', EXECUTION_PROFILES.BASE],
      },
    ],
  };
  assert.deepEqual(
    probeTargets([{ catalog }], 2).map((target) => target.selection.modelId),
    ['compatible'],
  );
});

void test('probe targets are the free offers with reasoning off, once each and capped', () => {
  const listed: ProbeListing[] = [
    {
      catalog: {
        nodeId: 'b'.repeat(64),
        models: [
          model('qwen'),
          model('paid', PAID),
          model('thinking', FREE, [REASONING_LEVELS.HIGH]),
        ],
      },
    },
    { catalog: { nodeId: 'a'.repeat(64), models: [model('qwen')] } },
    { catalog: { nodeId: 'b'.repeat(64), models: [model('qwen')] } },
  ];
  assert.deepEqual(probeTargets(listed, 10), [
    {
      nodeId: 'a'.repeat(64),
      selection: { modelId: 'qwen', variant: null, quantization: 'q4' },
    },
    {
      nodeId: 'b'.repeat(64),
      selection: { modelId: 'qwen', variant: null, quantization: 'q4' },
    },
  ]);
  assert.equal(probeTargets(listed, 1).length, 1);
  const many: ProbeListing[] = Array.from({ length: 100 }, (_, index) => ({
    catalog: {
      nodeId: index.toString(16).padStart(64, '0'),
      models: [model('qwen')],
    },
  }));
  assert.equal(
    probeTargets(many, Number.MAX_SAFE_INTEGER).length,
    SELLER_PROBE.maxProbesPerRun,
  );
});

void test('a quote with any price is refused before the probe sends anything', async () => {
  assert.equal(freeQuote({ offer: { maxAtomic: '0', prices: FREE } }), true);
  assert.equal(freeQuote({ offer: { maxAtomic: '1', prices: FREE } }), false);
  assert.equal(freeQuote({ offer: { maxAtomic: '0', prices: PAID } }), false);
  const executed: string[] = [];
  const target = {
    nodeId: 'a'.repeat(64),
    selection: { modelId: 'qwen', variant: null, quantization: 'q4' },
  };
  const summary = await runProbes(
    [target],
    {
      select: async () => ({
        quote: { offer: { maxAtomic: '0', prices: PAID } },
      }),
      execute: async (_winner, probed) => {
        executed.push(probed.nodeId);
        return true;
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(executed, []);
  assert.equal(summary.paidRefused, 1);
  assert.equal(summary.completed, 0);
});

void test('each target is tried once and a limit refusal is skipped without retry', async () => {
  const targets = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter) => ({
    nodeId: letter.repeat(64),
    selection: { modelId: 'qwen', variant: null, quantization: 'q4' },
  }));
  const selected: string[] = [];
  const failures: Record<string, Error> = {
    ['b'.repeat(64)]: new FreeClientError(
      FREE_EXECUTION_CODES.DAILY_CAP,
      true,
      true,
    ),
    ['c'.repeat(64)]: new FreeClientError(
      FREE_EXECUTION_CODES.BUYER_CAP,
      true,
      true,
    ),
    ['d'.repeat(64)]: new FreeClientError(
      FREE_EXECUTION_CODES.BUSY,
      true,
      true,
    ),
    ['e'.repeat(64)]: new FreeClientError(
      FREE_EXECUTION_CODES.ENGINE,
      true,
      true,
    ),
  };
  const summary = await runProbes(
    targets,
    {
      select: async (target) => {
        selected.push(target.nodeId);
        if (target.nodeId === 'f'.repeat(64)) throw new Error(CANARY);
        return { quote: { offer: { maxAtomic: '0', prices: FREE } } };
      },
      execute: async (_winner, target) => {
        const failure = failures[target.nodeId];
        if (failure) throw failure;
        return true;
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(
    selected,
    targets.map((target) => target.nodeId),
  );
  assert.deepEqual(summary, {
    completed: 1,
    limited: 3,
    unavailable: 1,
    failed: 1,
    paidRefused: 0,
    authRequired: 0,
  });
});

void test('the probe question is read privately and a bad file names only a code', async () => {
  await inHome(async (home) => {
    const path = sellerProbeLayout({ GYBLOS_HOME: home }).question;
    await assert.rejects(readProbeQuestion(path), {
      code: SELLER_PROBE_CODES.QUESTION_MISSING,
    });
    await mkdir(join(home, 'seller-probe'), { recursive: true });
    await writeFile(path, '   \n', { mode: 0o600 });
    await assert.rejects(readProbeQuestion(path), {
      code: SELLER_PROBE_CODES.QUESTION_INVALID,
    });
    await writeFile(path, 'x'.repeat(SELLER_PROBE.questionMaxBytes + 1), {
      mode: 0o600,
    });
    await assert.rejects(readProbeQuestion(path), {
      code: SELLER_PROBE_CODES.QUESTION_INVALID,
    });
    await writeFile(path, `${CANARY}\n`, { mode: 0o600 });
    assert.equal(await readProbeQuestion(path), CANARY);
  });
});

void test('the probe refuses a home holding a wallet and never prints the question', async () => {
  await inHome(async (home) => {
    const layout = sellerProbeLayout({ GYBLOS_HOME: home });
    await mkdir(join(layout.root, P2P_ROLES.BUYER), { recursive: true });
    await writeFile(layout.question, CANARY, { mode: 0o600 });
    await writeFile(
      join(layout.root, P2P_ROLES.BUYER, ROLE_KEY_FILES.buyer),
      '[]',
      { mode: 0o600 },
    );
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/seller-probe/src/main.ts', '--once'],
      {
        env: { PATH: process.env.PATH, HOME: home, GYBLOS_HOME: home },
        encoding: 'utf8',
        input: '',
        timeout: 60_000,
      },
    );
    assert.equal(run.status, 1);
    assert.deepEqual(JSON.parse(run.stderr), {
      ok: false,
      code: SELLER_PROBE_CODES.WALLET_PRESENT,
    });
    assert.ok(!`${run.stdout}${run.stderr}`.includes(CANARY));
  });
});

void test('the probe takes only --once or init', () => {
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/seller-probe/src/main.ts'],
    {
      env: {
        PATH: process.env.PATH,
        GYBLOS_HOME: join(tmpdir(), 'gyblos-seller-probe-unused'),
      },
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  assert.equal(run.status, 1);
  assert.deepEqual(JSON.parse(run.stderr), {
    ok: false,
    code: SELLER_PROBE_CODES.USAGE,
  });
});
