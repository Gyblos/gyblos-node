import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { quoteBuyerExecution } from '@gyblos/buyer/quote-startup';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';

type Runtime = Awaited<ReturnType<BuyerExecutionFactory>>;
type Choice = Parameters<NonNullable<Runtime['inspectChannel']>>[0];

function cast<T>(value: unknown): T {
  return value as T;
}

const SELLER = '34'.repeat(32);
const OWNER = '56'.repeat(32);
const BUYER = '2'.repeat(32);
const MINT = '1'.repeat(32);

void test('an unblocked key ledger leaves the picked seller to the channel rules', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-key-gate-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  await mkdir(join(home, 'buyer'), { recursive: true, mode: 0o700 });
  let close = async () => {};
  t.after(async () => {
    await close();
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
  const context = {
    prepared: {
      config: {
        request: { network: 'devnet', asset: MINT, maxAtomic: '1000' },
        sellers: [{ nodeId: SELLER, owner: OWNER }],
        discovery: { open: true },
        session: { depositAtomic: '10000', lifetimeMs: 3_600_000 },
      },
      stats: { rows: new Map(), async save() {} },
    },
    endpoint: {},
    relayOnly: false,
    role: {
      role: P2P_ROLES.BUYER,
      buyer: BUYER,
      mint: MINT,
      rpcUrl: 'http://127.0.0.1:1',
    },
    dependencies: {},
  } as unknown as Parameters<BuyerExecutionFactory>[0];
  const runtime = await quoteBuyerExecution({})(context);
  close = () => runtime.close();

  const result = await runtime.inspectChannel!(
    cast<Choice>({ nodeId: SELLER, owner: OWNER }),
    new AbortController().signal,
  );

  assert.notEqual(result.blocker, BUYER_KEY_CODES.REVIEW);
});
