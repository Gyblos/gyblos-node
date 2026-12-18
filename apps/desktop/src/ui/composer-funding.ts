import { usdcDigits } from '../funding/model';

const FULL_PERCENT = 100n;
const LAST_CHECKED = ' · last checked';

export type ComposerCap = { spentAtomic: string; limitAtomic: string };
export type ComposerLimit =
  { percent: number } | { review: true } | { freeOnly: true } | null;

export function composerFigures({
  balanceAtomic,
  lastBalanceAtomic = null,
  heldAtomic,
  cap,
  blocked,
}: {
  balanceAtomic: string | null;
  lastBalanceAtomic?: string | null;
  heldAtomic: string | null;
  cap: ComposerCap | null;
  blocked: boolean;
}) {
  const current = balanceAtomic === null ? null : BigInt(balanceAtomic);
  const last =
    current === null && lastBalanceAtomic !== null
      ? BigInt(lastBalanceAtomic)
      : null;
  const balance = current ?? last;
  const stale = current === null && last !== null ? LAST_CHECKED : '';
  const held = heldAtomic === null ? null : BigInt(heldAtomic);
  return {
    available: balance === null ? null : usdcDigits(String(balance)) + stale,
    held: held === null ? null : usdcDigits(String(held)),
    total:
      balance === null || held === null
        ? null
        : usdcDigits(String(balance + held)) + stale,
    limit: composerLimit(cap, blocked),
  };
}

function composerLimit(
  cap: ComposerCap | null,
  blocked: boolean,
): ComposerLimit {
  if (blocked) return { review: true };
  if (cap === null) return null;
  const limit = BigInt(cap.limitAtomic);
  if (limit === 0n) return { freeOnly: true };
  const percent = (BigInt(cap.spentAtomic) * FULL_PERCENT) / limit;
  return { percent: Number(percent > FULL_PERCENT ? FULL_PERCENT : percent) };
}
