import type { BuyerFunding } from '../funding/model';
import { committedAtomic } from '../x402-model';
import { composerFigures, type ComposerLimit } from './composer-funding';
import type { X402View } from './useX402';

const DEGREES_PER_PERCENT = 3.6;

export function ComposerFunding({
  buyer,
  checking,
  funding,
  held,
  opening = null,
  unsure = false,
  settling = false,
  reading = false,
}: {
  buyer: X402View;
  checking: boolean;
  funding: BuyerFunding | null;
  held: string | null;
  opening?: string | null;
  unsure?: boolean;
  settling?: boolean;
  reading?: boolean;
}) {
  const { policy, summary, error } = buyer.state;
  const pending = checking || reading || (!policy && !error && !buyer.settled);
  const matchingBudget =
    !!policy && summary.policy?.policyId === policy.policyId;
  const capped =
    matchingBudget &&
    !error &&
    summary.available &&
    summary.active &&
    !summary.blocked;
  const figures = composerFigures({
    balanceAtomic: funding?.balanceAtomic ?? null,
    lastBalanceAtomic: funding?.lastBalanceAtomic ?? null,
    heldAtomic: held,
    openingAtomic: opening,
    cap: capped
      ? {
          spentAtomic: String(committedAtomic(summary)),
          limitAtomic: summary.limitAtomic,
        }
      : null,
    blocked: summary.blocked || (summary.active && !matchingBudget),
  });
  return (
    <div className="pk-composer-tab">
      <ComposerFigure
        label="Total USDC"
        value={figures.total}
        checking={pending || settling || unsure}
        checkingText="Checking…"
      />
      <ComposerFigure
        label="Available USDC"
        value={figures.available}
        checking={pending || unsure}
        checkingText="Checking balance…"
        live
      />
      <ComposerFigure
        label="USDC in open channels"
        value={figures.held}
        checking={pending || (settling && held === null)}
        checkingText="Checking…"
      />
      {figures.limit && <ComposerLimitItem limit={figures.limit} />}
    </div>
  );
}

function ComposerFigure({
  label,
  value,
  checking,
  checkingText,
  live = false,
}: {
  label: string;
  value: string | null;
  checking: boolean;
  checkingText: string;
  live?: boolean;
}) {
  return (
    <span
      className="pk-tab-item"
      aria-live={live ? 'polite' : undefined}
      aria-busy={checking}
    >
      {live && <span className="sr-only">Balance, last checked, </span>}
      {label}{' '}
      <span className="pk-tab-value">
        {checking ? (
          <ValuePlaceholder label={checkingText} />
        ) : (
          <strong data-value>{value ?? 'Unknown'}</strong>
        )}
      </span>
    </span>
  );
}

function ValuePlaceholder({ label }: { label: string }) {
  return (
    <span className="pk-value-placeholder">
      <span className="sr-only">{label}</span>
    </span>
  );
}

function ComposerLimitItem({ limit }: { limit: NonNullable<ComposerLimit> }) {
  if ('review' in limit)
    return <span className="pk-tab-item pk-tab-limit">Review payment</span>;
  const percent = 'percent' in limit ? limit.percent : 0;
  return (
    <span className="pk-tab-item pk-tab-limit">
      <span
        className="pk-ring"
        aria-hidden="true"
        style={{
          background: `conic-gradient(var(--ink) ${percent * DEGREES_PER_PERCENT}deg, var(--line) 0deg)`,
        }}
      />
      {'freeOnly' in limit ? 'Free models only' : percent + '% of limit'}
    </span>
  );
}
