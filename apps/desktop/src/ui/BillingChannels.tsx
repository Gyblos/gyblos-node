import { useState } from 'react';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { modelFamily } from '@gyblos/protocol/model-family';

import type { DesktopChannel } from '../channels-model';
import { usdcDigits } from '../funding/model';
import { DESKTOP_LINK } from '../links/model';
import { ActionButton } from './ActionButton';
import { CHANNEL_COPY } from './channel-copy';
import {
  CHANNEL_VIEW,
  channelEnds,
  channelModels,
  channelSettingsSummary,
  channelSummary,
  channelTag,
  type ChannelView,
} from './channel-rows';
import { CloseChannelDialog, RecoverChannelDialog } from './ChannelDialogs';
import { BUTTON_VARIANT } from './constants';
import { DataCell, TableRow } from './DataTable';
import { DesktopLinkAnchor } from './DesktopLink';
import { InfoTip } from './Form';
import { Coins, GearSix } from './Icons';
import { Section } from './Management';
import { ModelMark } from './ModelMark';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { ScrollTable } from './ScrollTable';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { useChannelRows, type useChannels } from './useChannels';
import type { X402View } from './useX402';

const HEADINGS = ['Seller', 'Model', 'Used / deposit', 'Ends', 'State'];
type Row = ReturnType<typeof useChannelRows>['rows'][number];

function ChannelModel({ channel }: { channel: DesktopChannel }) {
  const models = channelModels(channel);
  if (!models) return '—';
  return (
    <span className="channel-model-cell" title={models.names}>
      <ModelMark family={modelFamily(models.latest)} name={models.latest} />
      <span aria-hidden={models.more ? true : undefined}>{models.latest}</span>
      {models.more && (
        <>
          <span className="channel-model-more" aria-hidden="true">
            {models.more}
          </span>
          <span className="visually-hidden">{models.names}</span>
        </>
      )}
    </span>
  );
}

function ChannelState({
  view,
  tag,
}: {
  view: ChannelView;
  tag: ReturnType<typeof channelTag>;
}) {
  return (
    <Tag
      tone={tag.tone}
      dot={view !== CHANNEL_VIEW.CLOSED}
      busy={tag.busy}
      wrap={
        tag.text === CHANNEL_COPY.returnedUnknown ||
        tag.text === CHANNEL_COPY.refundLost
      }
    >
      {tag.text}
    </Tag>
  );
}

function ChannelRow({
  row,
  action,
  noAnswerMinutes,
  now,
  onRecover,
  onClose,
}: {
  row: Row;
  action: boolean;
  noAnswerMinutes: number;
  now: number;
  onRecover(): void;
  onClose(): void;
}) {
  const { channel, view } = row;
  const seller = row.seller;
  const tag = channelTag(channel, view, noAnswerMinutes);
  return (
    <TableRow>
      <th scope="row">
        <DesktopLinkAnchor
          kind={DESKTOP_LINK.SELLER}
          value={channel.sellerNodeId}
          label={'Seller ' + seller + ' in the Explorer'}
        >
          <code>{seller}</code>
        </DesktopLinkAnchor>
      </th>
      <DataCell label="Model">
        <ChannelModel channel={channel} />
      </DataCell>
      <DataCell label="Used / deposit">
        <span className="preview-tabular">
          {usdcDigits(channel.usedAtomic)} / {usdcDigits(channel.depositAtomic)}{' '}
          USDC
        </span>
      </DataCell>
      <DataCell label="Ends">
        <span className="preview-tabular">{channelEnds(channel, now)}</span>
      </DataCell>
      <DataCell label="State">
        <ChannelState view={view} tag={tag} />
      </DataCell>
      {action && !row.needsAction && <td role="cell" />}
      {row.needsAction && (
        <DataCell label="Action">
          {view === CHANNEL_VIEW.OPENING ? (
            <Button
              onClick={row.check}
              disabled={row.checkBusy}
              aria-busy={row.checking}
              aria-label={'Check status for ' + seller}
            >
              {row.checking ? 'Checking…' : 'Check status'}
            </Button>
          ) : view === CHANNEL_VIEW.NEEDS_SOL ? (
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              onClick={onRecover}
              aria-label={'Recover deposit from ' + seller}
            >
              Recover
            </Button>
          ) : (
            <Button
              onClick={onClose}
              aria-label={'Close channel with ' + seller}
            >
              Close
            </Button>
          )}
        </DataCell>
      )}
    </TableRow>
  );
}

function ChannelSettingsSummary({
  buyer,
  onSettings,
}: {
  buyer?: X402View;
  onSettings(): void;
}) {
  const summary = channelSettingsSummary(buyer?.state.channels);
  if (!summary) return null;
  return (
    <section className="ui-section" aria-label="Channel settings">
      <div className="preview-settings-rows">
        <div>
          <span>
            Channel settings
            <small className="ui-help-text">{summary}</small>
          </span>
          <ActionButton
            icon={<GearSix size={16} />}
            label="Open Settings"
            onClick={onSettings}
          />
        </div>
      </div>
    </section>
  );
}

function ChannelNotices({
  stop,
  has,
}: {
  stop: boolean;
  has(view: ChannelView): boolean;
}) {
  return (
    <>
      {stop && <Notice tone={TONE.WARNING}>{CHANNEL_COPY.stop}</Notice>}
      {has(CHANNEL_VIEW.NEEDS_SOL) && (
        <Notice tone={TONE.WARNING}>{CHANNEL_COPY.needSol}</Notice>
      )}
      {has(CHANNEL_VIEW.UNCERTAIN) && (
        <Notice tone={TONE.INFO}>
          {CHANNEL_COPY.uncertain}{' '}
          <DesktopLinkAnchor kind={DESKTOP_LINK.CHANNELS_DOCS}>
            {CHANNEL_COPY.learnMore}
          </DesktopLinkAnchor>
        </Notice>
      )}
    </>
  );
}

function ChannelLinks({
  returned,
  payer,
}: {
  returned: boolean;
  payer: string | undefined;
}) {
  if (!returned && !payer) return null;
  return (
    <p className="ui-help-text">
      {returned && CHANNEL_COPY.returnedKept + ' '}
      {payer && (
        <DesktopLinkAnchor kind={DESKTOP_LINK.ADDRESS} value={payer}>
          {CHANNEL_COPY.explorer}
        </DesktopLinkAnchor>
      )}
    </p>
  );
}

function ChannelTable({
  rows,
  action,
  now,
  noAnswer,
  onRecover,
  onClose,
}: {
  rows: readonly Row[];
  action: boolean;
  now: number;
  noAnswer: ReadonlyMap<string, number>;
  onRecover(row: Row): void;
  onClose(row: Row): void;
}) {
  if (!rows.length)
    return (
      <p className="pk-empty-line">
        <Coins size={16} aria-hidden="true" />
        {CHANNEL_COPY.empty}
      </p>
    );
  return (
    <ScrollTable
      caption="Payment channels"
      regionLabel="Payment channels table"
      headings={action ? [...HEADINGS, 'Action'] : HEADINGS}
      resetKey={String(rows.length)}
    >
      {rows.map((row) => (
        <ChannelRow
          key={row.channel.sellerNodeId + row.channel.channelId}
          row={row}
          action={action}
          now={now}
          noAnswerMinutes={noAnswer.get(row.channel.channelId) ?? 0}
          onRecover={() => onRecover(row)}
          onClose={() => onClose(row)}
        />
      ))}
    </ScrollTable>
  );
}

export function BillingChannels(props: {
  buyer?: X402View;
  channels: ReturnType<typeof useChannels>;
  onAddFunds(): void;
  onSettings?(): void;
}) {
  const { channels, shown, rows, solLamports, action, has } = useChannelRows(
    props.channels,
    props.buyer,
  );
  const [recover, setRecover] = useState<Row | null>(null);
  const [closing, setClosing] = useState<Row | null>(null);
  const settings = props.buyer?.state.channels;
  const max = settings?.maxChannels ?? BATCH_SESSION_DEFAULTS.maxChannels;
  return (
    <>
      <Section
        title="Channels"
        action={<InfoTip label="channels" tip={CHANNEL_COPY.help} />}
        className="preview-titled-help"
      >
        <p className="ui-help-text">{channelSummary(shown, max)}</p>
        <ChannelNotices
          stop={settings?.whenExhausted === CHANNEL_WHEN_EXHAUSTED.STOP}
          has={has}
        />
        <ChannelTable
          rows={rows}
          action={action}
          now={channels.now}
          noAnswer={channels.overlay.noAnswer}
          onRecover={setRecover}
          onClose={setClosing}
        />
        <ChannelLinks
          returned={has(CHANNEL_VIEW.CLOSED)}
          payer={props.buyer?.state.policy?.payer}
        />
      </Section>
      {props.onSettings && (
        <ChannelSettingsSummary
          buyer={props.buyer}
          onSettings={props.onSettings}
        />
      )}
      <MotionPresence>
        {recover && (
          <RecoverChannelDialog
            row={recover}
            solLamports={solLamports}
            close={() => setRecover(null)}
            addSol={props.onAddFunds}
            retry={() => void channels.retry(recover.channel)}
          />
        )}
      </MotionPresence>
      <MotionPresence>
        {closing && (
          <CloseChannelDialog
            row={closing}
            close={() => setClosing(null)}
            confirm={() => void channels.close(closing.channel)}
          />
        )}
      </MotionPresence>
    </>
  );
}
