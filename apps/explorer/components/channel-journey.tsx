import { Fragment } from 'react';

import { CHAIN_TX_LABELS, operationHref } from '../lib/chain-txs-shape';
import { elapsedText, type ChannelStory } from '../lib/channel-page';
import type { ZoneFormat } from '../lib/format';
import { cx } from './board/cx';
import { SURFACE } from './board/styles';
import { TextLink } from './board/text-link';
import { Amount, dateText, KindTile, timeText } from './transactions';

const ROW_STEPS = 4;

const AXES = {
  row: {
    list: 'lg:flex-row',
    step: 'lg:w-auto lg:grid-cols-[24px_auto]',
    amount: 'lg:col-start-2 lg:row-start-2 lg:text-[15px] lg:leading-[22px]',
    when: 'lg:col-end-3',
    gap: 'lg:mx-4 lg:my-0 lg:h-6 lg:min-w-8 lg:flex-1 lg:gap-2.5 lg:border-l-0 lg:pl-0 lg:before:h-px lg:before:flex-1 lg:before:bg-edge lg:after:h-px lg:after:flex-1 lg:after:bg-edge',
  },
  column: { list: '', step: '', amount: '', when: '', gap: '' },
} as const;

export function ChannelJourney({
  steps,
  format,
  complete,
}: {
  steps: ChannelStory['steps'];
  format: ZoneFormat;
  complete: boolean;
}) {
  const axis = AXES[steps.length > ROW_STEPS ? 'column' : 'row'];
  return (
    <ol
      data-surface=""
      aria-label="Channel transactions"
      className={cx(
        SURFACE.panel,
        'flex flex-col px-3.5 py-4 md:p-5',
        axis.list,
      )}
    >
      {complete ? null : (
        <li className="mb-3 text-dim">
          The latest {steps.length} transactions of this channel.
        </li>
      )}
      {steps.map(({ tx, elapsed }) => (
        <Fragment key={operationHref(tx)}>
          {elapsed === null ? null : (
            <li
              className={cx(
                'my-1 ml-[11px] flex h-6.5 items-center border-l border-edge pl-5.5 text-xs whitespace-nowrap text-dim',
                axis.gap,
              )}
            >
              {elapsedText(elapsed)}
            </li>
          )}
          <li
            className={cx(
              'grid w-full shrink-0 grid-cols-[24px_minmax(0,1fr)_auto] gap-x-2.5',
              axis.step,
            )}
          >
            <KindTile kind={tx.kind} />
            <span className="leading-6 text-muted">
              {CHAIN_TX_LABELS[tx.kind]}
            </span>
            <span
              className={cx(
                'col-start-3 row-start-1 leading-6 font-medium',
                axis.amount,
              )}
            >
              <Amount value={tx.amount} money={tx.kind === 'distribute'} />
            </span>
            <TextLink
              variant="quiet"
              href={operationHref(tx)}
              title={format.zoned(tx.blockTime)}
              className={cx(
                'col-start-2 col-end-4 justify-self-start text-xs text-dim leading-[18px]',
                axis.when,
              )}
            >
              {dateText(format, tx.blockTime)}, {timeText(format, tx.blockTime)}
            </TextLink>
          </li>
        </Fragment>
      ))}
    </ol>
  );
}
