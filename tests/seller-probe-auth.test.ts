import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SELLER_FAILURE_PHASES } from '@gyblos/buyer/constants';
import { solanaChain } from '@gyblos/config/chain';
import { sellerProbeLayout } from '@gyblos/config/home-seller-probe';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  CONTROL_CODES,
  P2P_ROLES,
  type ControlCode,
} from '@gyblos/protocol/constants';
import { authRefused } from '@gyblos/seller-probe/auth';
import {
  SELLER_PROBE_CODES,
  SellerProbeError,
} from '@gyblos/seller-probe/constants';
import {
  runProbes,
  runResult,
  type ProbeSummary,
} from '@gyblos/seller-probe/run';

import { NATIVE_CAPABILITY } from './support/native-runtime';

const NODE = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const SELECTION = { modelId: 'qwen', variant: null, quantization: 'q4' };
const EMPTY: ProbeSummary = {
  completed: 0,
  limited: 0,
  unavailable: 0,
  failed: 0,
  paidRefused: 0,
  authRequired: 0,
};

void test('a quote refused for missing or expired buyer auth is told apart', () => {
  const quote = (code: ControlCode, nodeId = NODE) => ({
    nodeId,
    phase: SELLER_FAILURE_PHASES.QUOTE,
    code,
  });
  assert.equal(
    authRefused([quote(CONTROL_CODES.ACCESS_REQUIRED)], NODE, false),
    true,
  );
  assert.equal(authRefused([quote(CONTROL_CODES.EXPIRED)], NODE, true), true);
  assert.equal(
    authRefused([quote(CONTROL_CODES.EXPIRED)], NODE, false),
    false,
    'a lapsed seller readiness or offer is not an auth refusal',
  );
  assert.equal(authRefused([quote(CONTROL_CODES.BUSY)], NODE, true), false);
  assert.equal(
    authRefused([quote(CONTROL_CODES.ACCESS_REQUIRED, OTHER)], NODE, true),
    false,
  );
  assert.equal(
    authRefused(
      [
        {
          nodeId: NODE,
          phase: SELLER_FAILURE_PHASES.CONNECT,
          code: CONTROL_CODES.EXPIRED,
        },
      ],
      NODE,
      true,
    ),
    false,
  );
});

void test('an auth refusal is its own outcome', async () => {
  const summary = await runProbes(
    [{ nodeId: NODE, selection: SELECTION }],
    {
      select: async () => {
        throw new SellerProbeError(SELLER_PROBE_CODES.AUTH_REQUIRED);
      },
      execute: async () => true,
    },
    new AbortController().signal,
  );
  assert.deepEqual(summary, { ...EMPTY, authRequired: 1 });
});

void test('a run with nothing completed is not ok', () => {
  assert.deepEqual(runResult({ ...EMPTY, completed: 1, authRequired: 2 }), {
    ok: true,
  });
  assert.deepEqual(runResult({ ...EMPTY, authRequired: 3 }), {
    ok: false,
    code: SELLER_PROBE_CODES.AUTH_REQUIRED,
  });
  assert.deepEqual(runResult({ ...EMPTY, authRequired: 2, unavailable: 1 }), {
    ok: false,
    code: SELLER_PROBE_CODES.NO_PROBE_COMPLETED,
  });
  assert.deepEqual(runResult(EMPTY), {
    ok: false,
    code: SELLER_PROBE_CODES.NO_PROBE_COMPLETED,
  });
});

void test(
  'a probe home without a signed-in session refuses to run',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async () => {
    const { initializeBuyer, buyerInitDefaults } =
      await import('@gyblos/node/buyer-init');
    const { setupRole } = await import('@gyblos/node/roles');
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), 'gyblos-seller-probe-')),
    );
    const home = join(directory, 'home');
    const layout = sellerProbeLayout({ GYBLOS_HOME: home });
    const previous = process.env.GYBLOS_HOME;
    try {
      process.env.GYBLOS_HOME = layout.root;
      const network = SOLANA_NETWORKS.DEVNET;
      await initializeBuyer(buyerInitDefaults(network), {
        environment: process.env,
        network,
        prepareRole: () =>
          setupRole({
            role: P2P_ROLES.BUYER,
            mint: solanaChain(network).usdc,
            walletFree: true,
          }),
      });
      await writeFile(layout.question, 'question', { mode: 0o600 });
      const once = (environment: Record<string, string>) =>
        spawnSync(
          process.execPath,
          ['--import', 'tsx', 'apps/seller-probe/src/main.ts', '--once'],
          {
            env: {
              PATH: process.env.PATH,
              HOME: home,
              GYBLOS_HOME: home,
              ...environment,
            },
            encoding: 'utf8',
            input: '',
            timeout: 60_000,
          },
        );
      const missing = once({});
      assert.equal(missing.status, 1);
      assert.deepEqual(JSON.parse(missing.stderr), {
        ok: false,
        code: SELLER_PROBE_CODES.COLLECTOR_MISSING,
      });
      const run = once({ GYBLOS_COLLECTOR_URL: 'http://127.0.0.1:9/v1' });
      assert.equal(run.status, 1);
      assert.deepEqual(JSON.parse(run.stderr), {
        ok: false,
        code: SELLER_PROBE_CODES.LOGIN_REQUIRED,
      });
    } finally {
      if (previous === undefined) delete process.env.GYBLOS_HOME;
      else process.env.GYBLOS_HOME = previous;
      await rm(directory, { recursive: true, force: true });
    }
  },
);
