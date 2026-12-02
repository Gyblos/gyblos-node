import { ArrowCounterClockwise } from '@phosphor-icons/react';
import { useId, useState } from 'react';

import {
  RECOVERY_STATE,
  recoveryAge,
  recoveryMinutesLeft,
  recoverySolShortfall,
  solAmount,
  type RecoveryChannel,
} from '../recovery-model';
import { fundingAmount } from './BuyerFunding';
import { BUTTON_VARIANT } from './constants';
import { DetailSummary, type DetailItem } from './DetailSummary';
import { CopyField, FormActions } from './Form';
import { shortReference } from './history-presentation';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { useRecovery } from './useRecovery';

const STATUS = {
  [RECOVERY_STATE.GONE]: { label: 'Seller unreachable', tone: TONE.WARNING },
  [RECOVERY_STATE.WAITING]: { label: 'Recovering', tone: TONE.INFO },
  [RECOVERY_STATE.DONE]: { label: 'Recovered', tone: TONE.SUCCESS },
} as const;
const SECONDS_PER_MINUTE = 60;
const sellerName = (channel: RecoveryChannel) =>
  'Seller ' + shortReference(channel.seller);
const graceMinutes = (channel: RecoveryChannel) =>
  channel.graceSeconds === undefined
    ? undefined
    : Math.ceil(channel.graceSeconds / SECONDS_PER_MINUTE);

function rowLine(channel: RecoveryChannel, now: number) {
  const amount = fundingAmount(channel.returnAtomic);
  if (channel.state === RECOVERY_STATE.GONE)
    return amount + ' of your deposit is still in its channel.';
  if (channel.state === RECOVERY_STATE.DONE)
    return amount + ' returned to your wallet.';
  return channel.readyAt === undefined
    ? amount + ' returns to your wallet after the seller’s claim window.'
    : amount +
        ' returns to your wallet in about ' +
        recoveryMinutesLeft(channel.readyAt, now) +
        ' min.';
}

export function SellerRecovery({ payer }: { payer?: string }) {
  const recovery = useRecovery();
  const [openId, setOpenId] = useState<string | null>(null);
  const now = Date.now();
  const open = recovery.channels.find((item) => item.channelId === openId);
  if (!recovery.channels.length) return null;
  return (
    <section className="ui-section" aria-label="Seller channels">
      <div className="ui-section-title">
        <h2>Seller channels</h2>
      </div>
      <ul className="preview-method-list">
        {recovery.channels.map((channel) => (
          <li
            key={channel.channelId}
            className="preview-method-row"
            aria-label={sellerName(channel) + ' channel'}
          >
            <span className="ui-icon-tile" aria-hidden="true">
              <ArrowCounterClockwise size={18} />
            </span>
            <div className="preview-method-copy">
              <span className="preview-method-name">
                <h3>{sellerName(channel)}</h3>
                <Tag tone={STATUS[channel.state].tone} dot>
                  {STATUS[channel.state].label}
                </Tag>
              </span>
              <span className="ui-help-text">{rowLine(channel, now)}</span>
            </div>
            <div className="preview-method-actions">
              <Button
                variant={
                  channel.state === RECOVERY_STATE.GONE
                    ? BUTTON_VARIANT.PRIMARY
                    : undefined
                }
                onClick={() => setOpenId(channel.channelId)}
              >
                {channel.state === RECOVERY_STATE.GONE
                  ? 'Recover deposit'
                  : 'Details'}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      <MotionPresence>
        {open && (
          <RecoveryDialog
            channel={open}
            payer={payer}
            busy={recovery.busy === open.channelId}
            error={recovery.error}
            start={() => payer && void recovery.start(open.channelId, payer)}
            close={() => setOpenId(null)}
          />
        )}
      </MotionPresence>
    </section>
  );
}

function recoveryRows(channel: RecoveryChannel, now: number): DetailItem[] {
  const grace = graceMinutes(channel);
  if (channel.state === RECOVERY_STATE.DONE)
    return [{ label: 'Channel', value: 'Closed' }];
  return [
    { label: 'Channel', value: shortReference(channel.channelId) },
    ...(channel.state === RECOVERY_STATE.GONE
      ? [
          ...(channel.lastSeenAt === undefined
            ? []
            : [
                {
                  label: 'Last answer',
                  value: recoveryAge(channel.lastSeenAt, now),
                },
              ]),
          ...(grace === undefined
            ? []
            : [{ label: 'Wait before payout', value: grace + ' min' }]),
        ]
      : channel.readyAt === undefined
        ? []
        : [
            {
              label: 'Time left',
              value:
                'About ' + recoveryMinutesLeft(channel.readyAt, now) + ' min',
            },
          ]),
    {
      label: 'Network fee',
      value: 'About ' + solAmount(channel.feeLamports) + ' from this wallet',
    },
  ];
}

function recoveryNotice(channel: RecoveryChannel) {
  const spent = fundingAmount(channel.spentAtomic);
  const grace = graceMinutes(channel);
  if (channel.state === RECOVERY_STATE.GONE)
    return (
      'This closes the channel for good. The seller has ' +
      (grace === undefined ? 'a short window' : grace + ' min') +
      ' to claim the ' +
      spent +
      ' it earned; the rest returns to your wallet.'
    );
  if (channel.state === RECOVERY_STATE.WAITING)
    return channel.resumesAfterRestart
      ? 'The seller can still claim what it earned. Recovery resumes if you restart Gyblos.'
      : 'The seller can still claim what it earned. Keep Gyblos open until recovery finishes.';
  return (
    fundingAmount(channel.returnAtomic) +
    ' is back in your wallet. The seller kept ' +
    spent +
    ' for the answers it gave.'
  );
}

function RecoveryDialog({
  channel,
  payer,
  busy,
  error,
  start,
  close,
}: {
  channel: RecoveryChannel;
  payer?: string;
  busy: boolean;
  error: string;
  start(): void;
  close(): void;
}) {
  const now = Date.now();
  const done = channel.state === RECOVERY_STATE.DONE;
  const shortfall =
    channel.state === RECOVERY_STATE.GONE ? recoverySolShortfall(channel) : '0';
  const needsSol = shortfall !== '0';
  return (
    <Modal title="Recover deposit" close={close}>
      <div className="ui-form">
        <DetailSummary
          status={STATUS[channel.state]}
          meta={[channel.model, sellerName(channel)]
            .filter(Boolean)
            .join(' · ')}
          totals={[
            { label: 'Deposit', value: fundingAmount(channel.depositAtomic) },
            {
              label: done ? 'Seller kept' : 'Spent',
              value: fundingAmount(channel.spentAtomic),
            },
            {
              label: done ? 'Returned' : 'Returns to you',
              value: fundingAmount(channel.returnAtomic),
            },
          ]}
          rows={recoveryRows(channel, now)}
        />
        {needsSol ? (
          <SolNeeded channel={channel} shortfall={shortfall} payer={payer} />
        ) : (
          <Notice
            tone={
              channel.state === RECOVERY_STATE.GONE
                ? TONE.WARNING
                : done
                  ? TONE.SUCCESS
                  : TONE.INFO
            }
          >
            {recoveryNotice(channel)}
          </Notice>
        )}
        {error && <p role="alert">{error}</p>}
        <RecoveryActions
          channel={channel}
          disabled={needsSol || busy || !payer}
          busy={busy}
          start={start}
          close={close}
        />
      </div>
    </Modal>
  );
}

function SolNeeded({
  channel,
  shortfall,
  payer,
}: {
  channel: RecoveryChannel;
  shortfall: string | null;
  payer?: string;
}) {
  const id = useId();
  return (
    <>
      <Notice>
        {shortfall === null
          ? 'Could not check this wallet’s SOL. Recovery needs about ' +
            solAmount(channel.feeLamports) +
            ' for network fees.'
          : 'Add a little SOL first: recovery needs about ' +
            solAmount(channel.feeLamports) +
            ' for network fees, and this wallet has ' +
            solAmount(channel.solLamports ?? '0') +
            '.'}
      </Notice>
      {payer && (
        <CopyField
          id={id}
          label="Wallet address"
          value={payer}
          actionLabel="Copy address"
          onCopy={() => void window.desktopFunding?.copyAddress(payer)}
        />
      )}
    </>
  );
}

function RecoveryActions({
  channel,
  disabled,
  busy,
  start,
  close,
}: {
  channel: RecoveryChannel;
  disabled: boolean;
  busy: boolean;
  start(): void;
  close(): void;
}) {
  if (channel.state === RECOVERY_STATE.GONE)
    return (
      <FormActions>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={disabled}
          onClick={start}
        >
          {busy
            ? 'Starting recovery…'
            : 'Recover ' + fundingAmount(channel.returnAtomic)}
        </Button>
      </FormActions>
    );
  const explorer = window.desktopRecovery?.openTransaction;
  return (
    <FormActions>
      {channel.state === RECOVERY_STATE.DONE &&
        channel.signature &&
        explorer && (
          <Button onClick={() => void explorer(channel.channelId)}>
            View transaction in explorer
          </Button>
        )}
      <Button variant={BUTTON_VARIANT.PRIMARY} onClick={close}>
        {channel.state === RECOVERY_STATE.DONE ? 'Done' : 'Close'}
      </Button>
    </FormActions>
  );
}
