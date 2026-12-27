import {
  depositSplit,
  sharedAmount,
  type ChainTx,
  type ChainTxKind,
} from './chain-txs-shape';
import { UNITS } from './constants';
import { usdc } from './format';

const DEPOSITS: readonly ChainTxKind[] = ['open', 'top_up'];
const SETTLES: readonly ChainTxKind[] = ['settle', 'settle_and_seal'];
const CLOSES: readonly ChainTxKind[] = ['settle_and_seal', 'seal'];

const money = (atomic: bigint) => usdc(atomic, UNITS.centDecimals);

function total(steps: readonly ChainTx[], kinds: readonly ChainTxKind[]) {
  let sum = 0n;
  for (const { kind, amount } of steps) {
    if (!kinds.includes(kind)) continue;
    if (amount === null) return null;
    sum += amount;
  }
  return sum;
}

export function channelStory(newestFirst: readonly ChainTx[]) {
  const steps = [...newestFirst].reverse();
  const opened = steps.some(({ kind }) => kind === 'open');
  const deposited = opened ? total(steps, DEPOSITS) : null;
  const split = steps.map(depositSplit).find((found) => found !== null);
  return {
    steps: steps.map((tx, index) => {
      const before = steps[index - 1]?.blockTime ?? null;
      const several =
        sharedAmount(tx) || (tx.batched && tx.kind === 'distribute');
      return {
        tx,
        several,
        amount: several ? null : tx.amount,
        elapsed:
          before === null || tx.blockTime === null
            ? null
            : tx.blockTime - before,
      };
    }),
    deposited,
    settled: total(steps, SETTLES),
    closed: steps.some(({ kind }) => CLOSES.includes(kind)),
    split: split && split.deposited === deposited ? split : null,
  };
}
export type ChannelStory = ReturnType<typeof channelStory>;

export function channelTitle({
  deposited,
  settled,
  closed,
  split,
}: Pick<ChannelStory, 'deposited' | 'settled' | 'closed' | 'split'>) {
  if (deposited === null) return 'Payment channel';
  const whole = money(deposited);
  const used = split?.spent ?? settled;
  if (used === null) return `${whole} deposited`;
  if (closed)
    return `${used ? `${money(used)} spent` : 'Nothing spent'} of ${whole}`;
  return used ? `${money(used)} settled of ${whole}` : `${whole} deposited`;
}

export function elapsedText(elapsed: number) {
  const minutes = Math.floor(elapsed / UNITS.msPerMinute);
  const hours = Math.floor(elapsed / UNITS.msPerHour);
  const days = Math.floor(elapsed / UNITS.msPerDay);
  if (days) return days === 1 ? '1 day' : `${days} days`;
  const rest = minutes - (hours * UNITS.msPerHour) / UNITS.msPerMinute;
  if (hours) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  return minutes ? `${minutes} min` : '< 1 min';
}
