import { ArrowCounterClockwise } from '@phosphor-icons/react';
import { useState } from 'react';

import { MAINNET } from '@gyblos/config/network';

import { fundingAmount } from '../funding/model';
import {
  RECOVERY_STATE,
  recoveryAge,
  recoveryMinutesLeft,
  solAmount,
  type RecoveryChannel,
} from '../recovery-model';
import {
  RECOVERY_FUNDING,
  RECOVERY_VIEW,
  recoveryFundingStep,
  recoveryGraceMinutes,
  recoveryNotice,
  recoveryRowLine,
  recoverySolNeeded,
  recoveryStartable,
  recoveryView,
} from '../recovery-view';
import { BackupBeforeFunding, BuyerFundingAddress } from './BuyerFunding';
import { BUTTON_VARIANT } from './constants';
import { DetailSummary, type DetailItem } from './DetailSummary';
import { FormActions } from './Form';
import { shortReference } from './history-presentation';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import { useRecovery } from './useRecovery';
import { useDesktopWallet } from './WalletState';

const STATUS = {
  [RECOVERY_VIEW.GONE]: { label: 'Seller unreachable', tone: TONE.WARNING },
  [RECOVERY_VIEW.WAITING]: { label: 'Recovering', tone: TONE.INFO },
  [RECOVERY_VIEW.HALTED]: { label: 'Recovery stopped', tone: TONE.WARNING },
  [RECOVERY_VIEW.DONE]: { label: 'Recovered', tone: TONE.SUCCESS },
} as const;
const sellerName = (channel: RecoveryChannel) =>
  'Seller ' + shortReference(channel.seller);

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
                <Tag tone={STATUS[recoveryView(channel)].tone} dot>
                  {STATUS[recoveryView(channel)].label}
                </Tag>
              </span>
              <span className="ui-help-text">
                {recoveryRowLine(channel, now)}
              </span>
            </div>
            <div className="preview-method-actions">
              <Button
                variant={
                  recoveryStartable(channel, now)
                    ? BUTTON_VARIANT.PRIMARY
                    : undefined
                }
                onClick={() => {
                  setOpenId(channel.channelId);
                  void recovery.refresh();
                }}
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
            error={recovery.errors[open.channelId] ?? ''}
            start={() => payer && void recovery.start(open.channelId, payer)}
            close={() => {
              recovery.clearError(open.channelId);
              setOpenId(null);
            }}
          />
        )}
      </MotionPresence>
    </section>
  );
}

function recoveryRows(channel: RecoveryChannel, now: number): DetailItem[] {
  const grace = recoveryGraceMinutes(channel);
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
      : channel.readyAt === undefined || recoveryStartable(channel, now)
        ? []
        : [
            {
              label:
                recoveryView(channel) === RECOVERY_VIEW.HALTED
                  ? 'Try again in'
                  : 'Time left',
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
  const view = recoveryView(channel);
  const startable = recoveryStartable(channel, now);
  const shortfall = recoverySolNeeded(channel);
  const needsSol = shortfall !== '0';
  return (
    <Modal title="Recover deposit" close={close}>
      <div className="ui-form">
        <DetailSummary
          status={STATUS[view]}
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
              view === RECOVERY_VIEW.WAITING
                ? TONE.INFO
                : done
                  ? TONE.SUCCESS
                  : TONE.WARNING
            }
          >
            {recoveryNotice(channel, now)}
          </Notice>
        )}
        {error && <p role="alert">{error}</p>}
        <RecoveryActions
          channel={channel}
          disabled={!startable || needsSol || busy || !payer}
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
  const { funding, loading } = useBuyerFunding(payer);
  const step = recoveryFundingStep(funding, payer, loading, useDesktopWallet());
  const sol =
    funding?.network === MAINNET ? 'real SOL on Solana mainnet' : 'devnet SOL';
  return (
    <>
      <Notice>
        {(shortfall === null
          ? 'Could not check this wallet’s SOL. Recovery needs about ' +
            solAmount(channel.feeLamports) +
            ' for network fees.'
          : 'Recovery needs about ' +
            solAmount(channel.feeLamports) +
            ' for network fees, and this wallet has ' +
            solAmount(channel.solLamports ?? '0') +
            '.') +
          (funding ? ' Send a little ' + sol + ' to this wallet first.' : '')}
      </Notice>
      {step === RECOVERY_FUNDING.LOADING && <p>Checking the buyer wallet…</p>}
      {step === RECOVERY_FUNDING.UNAVAILABLE && (
        <p>Buyer wallet unavailable.</p>
      )}
      {step === RECOVERY_FUNDING.BACKUP && <BackupBeforeFunding />}
      {step === RECOVERY_FUNDING.ADDRESS && funding && (
        <BuyerFundingAddress funding={funding} />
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
  const halted = recoveryView(channel) === RECOVERY_VIEW.HALTED;
  if (channel.state === RECOVERY_STATE.GONE || halted)
    return (
      <FormActions>
        <Button onClick={close}>{halted ? 'Close' : 'Cancel'}</Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={disabled}
          onClick={start}
        >
          {busy
            ? 'Starting recovery…'
            : halted
              ? 'Try again'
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
