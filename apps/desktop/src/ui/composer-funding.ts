import { usdcDigits } from '../funding/model';

const FULL_PERCENT = 100n;
const LAST_CHECKED = ', last checked';

export type ComposerCap = { spentAtomic: string; limitAtomic: string };
export type ComposerLimit =
  { percent: number } | { review: true } | { freeOnly: true } | null;

export function composerFigures({
  balanceAtomic,
  lastBalanceAtomic = null,
  heldAtomic,
  openingAtomic = null,
  cap,
  blocked,
}: {
  balanceAtomic: string | null;
  lastBalanceAtomic?: string | null;
  heldAtomic: string | null;
  openingAtomic?: string | null;
  cap: ComposerCap | null;
  blocked: boolean;
}) {
  const current = balanceAtomic === null ? null : BigInt(balanceAtomic);
  const last =
    current === null && lastBalanceAtomic !== null
      ? BigInt(lastBalanceAtomic)
      : null;
  const wallet = current ?? last;
  const stale = current === null && last !== null ? LAST_CHECKED : '';
  const held = heldAtomic === null ? null : BigInt(heldAtomic);
  const opening = openingAtomic === null ? 0n : BigInt(openingAtomic);
  const total =
    current === null || held === null ? null : current + held + opening;
  return {
    available: wallet === null ? null : usdcDigits(String(wallet)) + stale,
    held: held === null ? null : heldDigits(held, opening),
    total: total === null ? null : usdcDigits(String(total)),
    limit: composerLimit(cap, blocked),
  };
}

function heldDigits(held: bigint, opening: bigint) {
  const digits = usdcDigits(String(held));
  if (opening === 0n) return digits;
  const pending = usdcDigits(String(opening)) + ' opening';
  return held === 0n ? pending : digits + ' + ' + pending;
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

export const MONEY_AGREEMENT = {
  AGREED: 'agreed',
  SETTLING: 'settling',
  UNREAD: 'unread',
} as const;

export function moneyAgreement({
  balanceAtomic,
  since,
  failedAfter,
  listedWith,
  changedAfter,
}: {
  balanceAtomic: string | null;
  since: number;
  failedAfter: number | null;
  listedWith: string | null;
  changedAfter: number;
}) {
  if (
    balanceAtomic === null ||
    (since > changedAfter && listedWith === balanceAtomic)
  )
    return MONEY_AGREEMENT.AGREED;
  return since <= changedAfter && failedAfter === changedAfter
    ? MONEY_AGREEMENT.UNREAD
    : MONEY_AGREEMENT.SETTLING;
}
