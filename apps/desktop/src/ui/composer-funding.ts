import { usdcDigits } from '../funding/model';

const FULL_PERCENT = 100n;

export type ComposerCap = { spentAtomic: string; limitAtomic: string };
export type ComposerLimit =
  { percent: number } | { review: true } | { freeOnly: true } | null;

export function composerFigures({
  balanceAtomic,
  heldAtomic,
  cap,
  blocked,
}: {
  balanceAtomic: string | null;
  heldAtomic: string | null;
  cap: ComposerCap | null;
  blocked: boolean;
}) {
  const balance = balanceAtomic === null ? null : BigInt(balanceAtomic);
  const held = heldAtomic === null ? null : BigInt(heldAtomic);
  return {
    available: balance === null ? null : usdcDigits(String(balance)),
    held: held === null ? null : usdcDigits(String(held)),
    total:
      balance === null || held === null
        ? null
        : usdcDigits(String(balance + held)),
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
