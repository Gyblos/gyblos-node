import { setTimeout as delay } from 'node:timers/promises';

import type { CliE2eHost } from '../cli-e2e-host';
import { LOAD } from './constants';
import type { LoadAnswer } from './stream-ask';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

async function heldBy(buyer: Buyer) {
  const channels = await buyer.pool();
  return {
    reservedAtomic: String(
      channels.reduce(
        (total, { stored }) =>
          total + BigInt(stored?.snapshot.reservedAtomic ?? '0'),
        0n,
      ),
    ),
    unresolved: channels.filter(
      (channel) =>
        channel.uncertain ||
        channel.stored?.pending ||
        channel.stored?.openingPending,
    ).length,
  };
}

export async function askAfterLoad(
  buyers: readonly Buyer[],
  ask: (buyer: number) => Promise<LoadAnswer>,
) {
  const rows = [];
  for (const [index, buyer] of buyers.entries()) {
    const before = await heldBy(buyer);
    const started = performance.now();
    const errors: string[] = [];
    let answer = await ask(index);
    while (answer.error && errors.length < LOAD.recoveryTries) {
      errors.push(answer.error);
      await delay(LOAD.recoveryRetryMs);
      answer = await ask(index);
    }
    rows.push({
      buyer: index,
      answer,
      answered: answer.error === null,
      errors,
      waitedMs: Math.round(performance.now() - started),
      before,
      after: await heldBy(buyer),
    });
  }
  return rows;
}
