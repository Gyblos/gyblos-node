import { ArrowUpRight, CurrencyCircleDollar } from '@phosphor-icons/react';

import { DEVNET_USDC } from '@gyblos/config/network';

import { recordNetwork } from '../network/model';
import {
  X402_ACTION,
  x402Amount,
  x402Asset,
  x402Explorer,
  type X402Record,
} from '../x402-model';
import { DataCell } from './DataTable';
import { historyDate, shortReference } from './history-presentation';
import { statusTone } from './status-tone';
import { Tag } from './Tag';
import { IconButton } from './UI';
import type { X402View } from './useX402';

export function UsdcPaymentRow({
  record,
  buyer,
  onOpen,
}: {
  record: X402Record;
  buyer: X402View;
  onOpen?(): void;
}) {
  const date = new Date(record.at);
  const status = record.free
    ? 'Free'
    : record.sessionApproval
      ? 'Channel approval'
      : 'Confirmed';
  return (
    <tr>
      <th scope="row">
        {Number.isFinite(date.getTime()) ? (
          <time dateTime={date.toISOString()}>{historyDate(record.at)}</time>
        ) : (
          'Date unavailable'
        )}
      </th>
      <DataCell label="Source">Chat</DataCell>
      <DataCell label="Method">
        <span className="preview-method">
          <CurrencyCircleDollar size={16} />
          {record.policy.mint === DEVNET_USDC ? 'USDC' : 'x402'}
        </span>
      </DataCell>
      <DataCell label="Amount">
        {record.free
          ? '0'
          : '− ' + x402Amount(record.chargeAtomic, record.policy)}{' '}
        {x402Asset(record.policy)}
      </DataCell>
      <DataCell label="Status">
        <Tag tone={statusTone(status)} dot>
          {status}
        </Tag>
        <small className="activity-row-meta">
          {record.selectedModel ?? record.policy.model}
        </small>
      </DataCell>
      <DataCell label="Payment ID">
        {record.transaction && !buyer.busy ? (
          <a
            href={x402Explorer(
              record.transaction,
              recordNetwork(record.policy.network),
            )}
            aria-label="View transaction in explorer"
            onClick={(event) => {
              event.preventDefault();
              void buyer.run({ action: X402_ACTION.EXPLORER, id: record.id });
            }}
          >
            {shortReference(record.transaction)}
          </a>
        ) : (
          '—'
        )}
      </DataCell>
      <DataCell label="Details">
        {onOpen ? (
          <IconButton label="Open chat" onClick={onOpen}>
            <ArrowUpRight size={14} />
          </IconButton>
        ) : (
          '—'
        )}
      </DataCell>
    </tr>
  );
}
