import { usdcDigits } from '../funding/model';

const FULL_PERCENT = 100n;
const LAST_CHECKED = ', last checked';

export type ComposerCap = { spentAtomic: string; limitAtomic: string };
export type ComposerLimit =
  { percent: number } | { review: true } | { freeOnly: true } | null;

export type KnownTotal = {
  balanceAtomic: string;
  heldAtomic: string;
  channels: string;
  since: number;
  deposited: boolean;
};

export function knownTotal(
  known: KnownTotal | null,
  {
    balanceAtomic,
    heldAtomic,
    openingAtomic,
    channels,
    since,
    agreed,
    returning,
  }: {
    balanceAtomic: string | null;
    heldAtomic: string | null;
    openingAtomic: string | null;
    channels: string;
    since: number;
    agreed: boolean;
    returning: boolean;
  },
): KnownTotal | null {
  if (returning) return null;
  if (balanceAtomic === null || heldAtomic === null || openingAtomic === null)
    return known;
  const opening = BigInt(openingAtomic);
  if (opening === 0n)
    return !agreed || (known?.since === since && !known.deposited)
      ? known
      : { balanceAtomic, heldAtomic, channels, since, deposited: false };
  if (known?.heldAtomic !== heldAtomic || known.channels !== channels)
    return null;
  if (known.balanceAtomic === balanceAtomic)
    return known.deposited || BigInt(balanceAtomic) < opening ? null : known;
  if (BigInt(balanceAtomic) + opening !== BigInt(known.balanceAtomic))
    return null;
  return known.deposited ? known : { ...known, deposited: true };
}

const REFUND_SUMS = 4096;

export type LandedMoney = {
  balanceAtomic: string;
  landed: readonly {
    channelId: string;
    depositAtomic: string;
    usedAtomic: string;
  }[];
};

export function refundUnseen(last: LandedMoney, now: LandedMoney) {
  let arrived = BigInt(now.balanceAtomic) - BigInt(last.balanceAtomic);
  const before = new Set(last.landed.map((row) => row.channelId));
  const after = new Set(now.landed.map((row) => row.channelId));
  for (const row of last.landed)
    if (!after.has(row.channelId))
      arrived -= BigInt(row.depositAtomic) - BigInt(row.usedAtomic);
  const held: bigint[] = [];
  for (const row of now.landed) {
    if (!before.has(row.channelId)) {
      arrived += BigInt(row.depositAtomic);
      continue;
    }
    held.push(BigInt(row.depositAtomic) - BigInt(row.usedAtomic));
  }
  if (arrived <= 0n) return false;
  const refunds = new Set([0n]);
  for (const amount of held)
    for (const sum of [...refunds]) {
      if (sum + amount === arrived || refunds.size > REFUND_SUMS) return true;
      if (sum + amount < arrived) refunds.add(sum + amount);
    }
  return false;
}

export function composerFigures({
  balanceAtomic,
  lastBalanceAtomic = null,
  heldAtomic,
  openingAtomic = null,
  known = null,
  cap,
  blocked,
}: {
  balanceAtomic: string | null;
  lastBalanceAtomic?: string | null;
  heldAtomic: string | null;
  openingAtomic?: string | null;
  known?: KnownTotal | null;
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
    current === null || held === null
      ? null
      : opening === 0n
        ? String(current + held)
        : known && String(BigInt(known.balanceAtomic) + held);
  const leaving =
    opening > 0n && total !== null && known?.deposited === false ? opening : 0n;
  const balance = wallet === null ? null : wallet - leaving;
  return {
    available: balance === null ? null : usdcDigits(String(balance)) + stale,
    held: held === null ? null : heldDigits(held, opening),
    total: total === null ? null : usdcDigits(total),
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
