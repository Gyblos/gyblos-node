import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { sellerProbeLayout } from '@gyblos/config/home-seller-probe';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { buildBuyerInit, buyerInitDefaults } from '@gyblos/node/buyer-init';
import { REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { withProbeCleanup } from '@gyblos/seller-probe/cleanup';
import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from '@gyblos/seller-probe/constants';
import { freeOnlyDiscovery } from '@gyblos/seller-probe/free-only';
import {
  probeRoute,
  probeTargets,
  type ProbeListing,
} from '@gyblos/seller-probe/plan';
import { readProbeQuestion } from '@gyblos/seller-probe/question';
import { runProbes } from '@gyblos/seller-probe/run';
import { discoverTargets } from '@gyblos/seller-probe/targets';

const CANARY = 'probe-question-canary-91c2';
const FREE = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
const SELECTION = { modelId: 'qwen', variant: null, quantization: 'q4' };

async function inHome(run: (home: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-seller-probe-'));
  try {
    await run(join(directory, 'home'));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

void test('a question file readable by others is refused', async () => {
  await inHome(async (home) => {
    const path = sellerProbeLayout({ GYBLOS_HOME: home }).question;
    await mkdir(join(home, 'seller-probe'), { recursive: true });
    await writeFile(path, CANARY, { mode: 0o600 });
    await chmod(path, 0o644);
    await assert.rejects(readProbeQuestion(path), {
      code: SELLER_PROBE_CODES.QUESTION_INVALID,
    });
  });
});

void test('a probe route puts the pinned seller first in open discovery', () => {
  const nodeId = 'a'.repeat(64);
  assert.deepEqual(probeRoute({ nodeId, selection: SELECTION }), {
    pinnedNodeId: nodeId,
    previousSeller: nodeId,
    open: true,
  });
});

function freeOffers(count: number): ProbeListing[] {
  return Array.from({ length: count }, (_, index) => ({
    catalog: {
      nodeId: index.toString(16).padStart(64, '0'),
      models: [
        {
          ...SELECTION,
          pricing: FREE,
          reasoning: [REASONING_LEVELS.OFF],
        },
      ],
    },
  }));
}

const offerIndexes = (targets: readonly { nodeId: string }[]) =>
  targets.map((target) => Number(`0x${target.nodeId}`));

void test('a run starts its window at a random offer and wraps past the end', () => {
  const listed = freeOffers(100);
  const cap = SELLER_PROBE.maxProbesPerRun;
  const seen = new Set<string>();
  for (const draw of [0, 0.4, 0.8])
    for (const target of probeTargets(listed, cap, () => draw))
      seen.add(target.nodeId);
  assert.equal(seen.size, 100);
  assert.deepEqual(offerIndexes(probeTargets(listed, cap, () => 0.8)), [
    ...Array.from({ length: 20 }, (_, index) => 80 + index),
    ...Array.from({ length: 20 }, (_, index) => index),
  ]);
});

void test('the window does not depend on when the run starts', () => {
  const listed = freeOffers(48);
  const window = (draw: number) =>
    offerIndexes(
      probeTargets(listed, SELLER_PROBE.maxProbesPerRun, () => draw),
    );
  assert.equal(window(40 / 48)[0], 40);
  assert.equal(new Set([...window(0), ...window(40 / 48)]).size, 48);
});

void test('selection settings that are not free-only are refused', () => {
  const plan = buildBuyerInit(buyerInitDefaults(SOLANA_NETWORKS.DEVNET));
  assert.equal(freeOnlyDiscovery(plan), plan.discovery?.baseUrl);
  const refused = [
    { ...plan, request: { ...plan.request, maxAtomic: '1' } },
    {
      ...plan,
      request: {
        ...plan.request,
        priceCeilings: { inputAtomicPerMtok: '1', outputAtomicPerMtok: '0' },
      },
    },
    {
      ...plan,
      request: {
        ...plan.request,
        priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '1' },
      },
    },
    { ...plan, discovery: undefined },
    {
      ...plan,
      discovery: { baseUrl: 'https://index.test', paidAuto: true as const },
    },
  ];
  for (const config of refused)
    assert.throws(() => freeOnlyDiscovery(config), {
      code: SELLER_PROBE_CODES.NOT_FREE,
    });
});

void test('a quote with only an input price or only a budget is refused before execution', async () => {
  const executed: number[] = [];
  const offers = [
    { maxAtomic: '0', prices: { ...FREE, inputAtomicPerMtok: '5' } },
    { maxAtomic: '7', prices: FREE },
  ];
  const summary = await runProbes(
    offers.map((_, index) => ({
      nodeId: String(index).repeat(64),
      selection: SELECTION,
    })),
    {
      select: async (target) => ({
        quote: { offer: offers[Number(target.nodeId[0])]! },
      }),
      execute: async (_winner, target) => {
        executed.push(Number(target.nodeId[0]));
        return true;
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(executed, []);
  assert.equal(summary.paidRefused, 2);
});

void test('one measurement spans the selection and the execution of each probe', async () => {
  const events: string[] = [];
  await runProbes(
    [{ nodeId: 'a'.repeat(64), selection: SELECTION }],
    {
      measure: async (run) => {
        events.push('start');
        try {
          return await run();
        } finally {
          events.push('end');
        }
      },
      select: async () => {
        events.push('select');
        return { quote: { offer: { maxAtomic: '0', prices: FREE } } };
      },
      execute: async () => {
        events.push('execute');
        return true;
      },
    },
    new AbortController().signal,
  );
  assert.deepEqual(events, ['start', 'select', 'execute', 'end']);
});

void test('a run that runs out of time stops with its own code', async () => {
  const controller = new AbortController();
  const targets = ['a', 'b'].map((letter) => ({
    nodeId: letter.repeat(64),
    selection: SELECTION,
  }));
  await assert.rejects(
    runProbes(
      targets,
      {
        select: async () => {
          controller.abort();
          throw new Error('aborted');
        },
        execute: async () => true,
      },
      controller.signal,
    ),
    { code: SELLER_PROBE_CODES.RUN_TIMEOUT },
  );
});

void test('a run that times out during discovery reports RUN_TIMEOUT', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    discoverTargets('http://127.0.0.1:9/v1', 0, controller.signal),
    { code: SELLER_PROBE_CODES.RUN_TIMEOUT },
  );
});

void test('a failed cleanup keeps the run failure and is recorded separately', async () => {
  const records: DiagnosticRecord[] = [];
  const closed: string[] = [];
  await assert.rejects(
    withProbeCleanup(
      async () => {
        throw new SellerProbeError(SELLER_PROBE_CODES.NODE_KEY);
      },
      [
        async () => {
          closed.push('receipts');
          throw new Error(CANARY);
        },
        async () => {
          closed.push('endpoint');
        },
      ],
      (record) => records.push(record),
    ),
    { code: SELLER_PROBE_CODES.NODE_KEY },
  );
  assert.deepEqual(closed, ['receipts', 'endpoint']);
  assert.equal(records.length, 1);
  assert.equal(records[0]?.code, SELLER_PROBE_CODES.CLEANUP_FAILED);
  assert.ok(!JSON.stringify(records).includes(CANARY));
});

void test('the probe refuses to run with observations off', async () => {
  await inHome(async (home) => {
    const layout = sellerProbeLayout({ GYBLOS_HOME: home });
    await mkdir(layout.root, { recursive: true });
    await writeFile(layout.question, CANARY, { mode: 0o600 });
    const run = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/seller-probe/src/main.ts', '--once'],
      {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          GYBLOS_HOME: home,
          GYBLOS_OBSERVATIONS: 'off',
        },
        encoding: 'utf8',
        input: '',
        timeout: 60_000,
      },
    );
    assert.equal(run.status, 1);
    assert.deepEqual(JSON.parse(run.stderr), {
      ok: false,
      code: SELLER_PROBE_CODES.OBSERVATIONS_OFF,
    });
    assert.ok(!`${run.stdout}${run.stderr}`.includes(CANARY));
  });
});
