import type { DepositSplit as Split } from '../lib/chain-txs-shape';
import { rateFigure } from '../lib/figures';
import { WHOLE_PERCENT } from './board/constants';
import { cx } from './board/cx';
import { figureText } from './board/figure-text';
import { SURFACE } from './board/styles';
import { Amount } from './transactions';

const FILLS = {
  money: 'bg-money',
  chart: 'bg-chart',
  dim: 'bg-dim',
  edge: 'bg-edge',
} as const;
const LEAST_WIDTH = 0.35;
const BAR =
  'flex h-2.5 gap-0.5 animate-[split-wipe_400ms_var(--ease-data)_backwards] [&>i]:min-w-[3px] [&>i]:rounded-xs';

const shareText = (share: number) => {
  const figure = rateFigure(share);
  return figure && figureText(figure.value, figure.kind);
};

export function DepositSplit({
  split: { deposited, spent, parts },
}: {
  split: Split;
}) {
  const refunded = parts.at(-1)!;
  const used = parts.slice(0, -1).filter(({ value }) => value > 0n);
  const width = Math.max((1 - refunded.share) * WHOLE_PERCENT, LEAST_WIDTH);
  return (
    <div data-surface="" className={cx(SURFACE.panel, 'px-3.5 py-4 md:p-5')}>
      <div className="mb-2.5 flex justify-between gap-3 text-muted">
        <span>
          <Amount value={deposited} /> deposited
        </span>
        <span>
          {spent ? (
            <>
              <Amount value={spent} /> spent
            </>
          ) : (
            'Nothing spent'
          )}
        </span>
      </div>
      <div aria-hidden>
        <div className={BAR}>
          {spent ? (
            <i className="bg-ink" style={{ width: `${width}%` }} />
          ) : null}
          <i className="flex-1 bg-edge" />
        </div>
        {spent ? (
          <>
            <svg
              viewBox="0 0 100 10"
              preserveAspectRatio="none"
              className="h-[18px] w-full opacity-10"
            >
              <path fill="currentColor" d={`M0 0H${width}L100 10H0z`} />
            </svg>
            <div className={BAR}>
              {used.map(({ label, tone, share }) => (
                <i
                  key={label}
                  className={FILLS[tone]}
                  style={{ flex: share }}
                />
              ))}
            </div>
          </>
        ) : null}
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-4 md:grid-cols-4">
        {parts.map(({ label, tone, value, share }) => (
          <div key={label}>
            <dt className="flex items-center gap-1.5 text-muted">
              <i
                aria-hidden
                className={cx('size-[7px] rounded-[2px]', FILLS[tone])}
              />
              {label}
            </dt>
            <dd className="font-medium">
              <Amount value={value} />
              {value ? (
                <small className="ml-1.5 text-xs font-normal text-dim">
                  {shareText(share)}
                </small>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
