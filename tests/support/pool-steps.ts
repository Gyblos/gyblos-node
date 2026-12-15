import assert from 'node:assert/strict';

import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  SESSION_CODES,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import {
  documented,
  OPERATION_MS,
  sellerOf,
  TOTAL,
  type PoolReal,
} from './pool-observation';

export async function reopen(real: PoolReal) {
  const pool = await real.fixture.options.pool(TOTAL);
  real.pool = pool;
  real.buyer = createBuyerSessionPool({
    ...real.fixture.options,
    pool: async () => pool,
    policy: { ...real.fixture.options.policy, renewalBudgetAtomic: TOTAL },
  });
}

export async function shuttered(real: PoolReal) {
  await real.buyer.close();
  await real.pool.dispose();
}

export function setAcceptance(real: PoolReal, index: number, broken: boolean) {
  const service = real.fixture.rigs[index]!.seller();
  const original = real.accept.get(index);
  if (!original) return;
  service.accept = broken
    ? async () => {
        throw new Error('synthetic lost approval');
      }
    : original;
}

export async function executeStep(
  real: PoolReal,
  charged: Set<string>,
  index: number,
  request: number,
) {
  const offer = real.fixture.offers[index]!;
  const key = `${sellerOf(real, index)}:${request}`;
  try {
    await real.buyer.execute(
      await offer.quote(request),
      offer.input,
      AbortSignal.timeout(OPERATION_MS),
    );
  } catch (error) {
    return `refused:${documented(error)}`;
  }
  assert.ok(
    !charged.has(key),
    'A8 a charged request id is never admitted again',
  );
  charged.add(key);
  return 'admitted';
}

export async function interruptStep(
  real: PoolReal,
  charged: Set<string>,
  index: number,
  request: number,
) {
  setAcceptance(real, index, true);
  try {
    return await executeStep(real, charged, index, request);
  } finally {
    setAcceptance(real, index, false);
  }
}

export async function observationStep(
  real: PoolReal,
  index: number,
  confirmed: boolean,
) {
  real.fixture.rigs[index]!.confirmed(confirmed);
  return confirmed ? 'settled' : 'absent';
}

export async function repeatStep(real: PoolReal, index: number) {
  const id = sellerOf(real, index);
  const requestId = 'ab'.repeat(16);
  try {
    await real.pool.begin(id, requestId);
  } catch (error) {
    const code = documented(error);
    return code === SESSION_CODES.BINDING ? 'unavailable' : `refused:${code}`;
  }
  let second = 'admitted';
  try {
    await real.pool.begin(id, requestId);
  } catch (error) {
    second = documented(error);
  }
  assert.notEqual(second, 'admitted', 'A8 a repeated begin is refused');
  assert.equal(await real.pool.resolve(id, requestId), true);
  assert.equal(
    await real.pool.resolve(id),
    true,
    'A8 a repeated resolve agrees',
  );
  return `repeated:${second}`;
}

export async function renewStep(
  real: PoolReal,
  index: number,
  retire: boolean,
  delta: number,
) {
  const id = sellerOf(real, index);
  await shuttered(real);
  await reopen(real);
  const row = (await real.pool.list()).find(
    (entry) => entry.terms.sellerNodeId === id,
  );
  const channelId = row?.stored?.snapshot.channelId ?? '';
  if (!row || !channelId) return 'unavailable';
  try {
    await real.pool.renew(
      id,
      channelId,
      { ...row.terms, expiresAt: row.terms.expiresAt + delta },
      retire,
    );
    return 'renewed';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

export async function maintenanceStep(real: PoolReal, closing: boolean) {
  try {
    if (closing) await real.buyer.settle(AbortSignal.timeout(OPERATION_MS));
    else await real.buyer.reconcile(AbortSignal.timeout(OPERATION_MS));
    return closing ? 'settled' : 'reconciled';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

export async function closeStep(real: PoolReal, index: number) {
  try {
    await real.buyer.closeChannel(
      sellerOf(real, index),
      AbortSignal.timeout(OPERATION_MS),
    );
    return 'closed';
  } catch (error) {
    return `refused:${documented(error)}`;
  }
}

export async function allocateOverStep(real: PoolReal) {
  const funded = real.funded.length;
  await assert.rejects(
    real.pool.allocate({
      ...real.fixture.rigs[1]!.terms,
      sellerNodeId: '78'.repeat(32),
      depositAtomic: String(real.total + 1n),
    }),
    UnsentChannelLimitError,
  );
  assert.equal(
    real.funded.length,
    funded,
    'A1 an over-budget allocation funds no deposit',
  );
  return 'refused';
}
