import { readFileSync, renameSync, writeFileSync } from 'node:fs';

import { RealRunRefusal } from './key';

export function moneyLedger(
  file: string,
  totalUsd: number,
  thisRunUsd = totalUsd,
) {
  let spent = 0;
  let held = 0;
  const read = () => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return 0;
      throw error;
    }
    const usd = Number(/^\{"usd":([0-9.e-]+)\}\n$/.exec(text)?.[1] ?? NaN);
    if (!Number.isFinite(usd) || usd < 0)
      throw new RealRunRefusal(`The record of money spent is damaged: ${file}`);
    return usd;
  };
  const save = () => {
    writeFileSync(`${file}.next`, `{"usd":${spent + held}}\n`, { mode: 0o600 });
    renameSync(`${file}.next`, file);
  };
  spent = read();
  const before = spent;
  const limitUsd = Math.min(totalUsd, before + thisRunUsd);
  return {
    hold(usd: number): boolean {
      if (!(spent + held + usd <= limitUsd)) return false;
      held += usd;
      save();
      return true;
    },
    settle(heldUsd: number, paidUsd: number) {
      held = Math.max(0, held - heldUsd);
      spent += paidUsd;
      save();
    },
    total: () => spent,
    now: () => spent - before,
  };
}
export type MoneyLedger = ReturnType<typeof moneyLedger>;
