import assert from 'node:assert/strict';

import { record } from '@gyblos/gateway/contract';
import {
  channelCost,
  priceFor,
  type ManagedPrice,
} from '@gyblos/gateway/managed-pricing';
import { usage } from '@gyblos/gateway/usage';

import { object, type account } from './gateway-workerd-client';

export type Owner = Awaited<ReturnType<typeof account>>;
export type Reply = Awaited<ReturnType<Owner['ask']>>;

export async function usageReply(reply: Reply) {
  const id = reply.headers.get('x-request-id');
  assert.ok(id);
  const body = await object(reply);
  assert.ok(!('gyblos_payment' in body));
  const counts = usage(body);
  assert.ok(counts && counts.input > 0 && counts.output > 0);
  return { id, counts };
}

export async function charge(
  owner: Owner,
  line: Awaited<ReturnType<typeof usageReply>>,
  price: ManagedPrice,
) {
  return activityCharge(
    await object(await owner.call('summary')),
    owner.keyId,
    line,
    price,
  );
}

export function activityCharge(
  { recent }: Record<string, unknown>,
  keyId: string,
  { id, counts }: Awaited<ReturnType<typeof usageReply>>,
  price: ManagedPrice,
) {
  const cost = priceFor(price, counts);
  assert.ok(Array.isArray(recent));
  const rows = recent.filter(record).filter((event) => event.id === id);
  assert.equal(rows.length, 1);
  const event = rows[0]!;
  assert.ok(event.keyId === keyId);
  assert.equal(event.status, 'ok');
  assert.equal(event.input, counts.input);
  assert.equal(event.output, counts.output);
  assert.equal(event.cachedInputTokens, counts.cachedInputTokens ?? null);
  assert.equal(event.costMicros, cost);
  assert.equal(event.heldMicros, 0);
  return { id, cost, approved: channelCost(price, counts), counts };
}

export type Charge = Awaited<ReturnType<typeof charge>>;
export async function reconcile(
  owner: Owner,
  initial: number,
  charges: Charge[],
) {
  reconcileCredits(await object(await owner.call('credits')), initial, charges);
}

export function reconcileCredits(
  balance: Record<string, unknown>,
  initial: number,
  charges: Charge[],
) {
  const spent = charges.reduce((total, line) => total + line.cost, 0);
  assert.equal(balance.availableMicros, initial - spent);
  assert.equal(balance.heldMicros, 0);
  assert.deepEqual(balance.methods, []);
  assert.ok(Array.isArray(balance.entries));
  const captures = balance.entries
    .filter(record)
    .filter((row) => row.kind === 'capture');
  assert.equal(captures.length, charges.length);
  for (const line of charges) {
    const matching = captures.filter((row) => row.ref === line.id);
    assert.equal(matching.length, 1);
    assert.equal(matching[0]!.amountMicros, line.cost);
  }
}
