import { Delete02Icon, Key01Icon } from '@hugeicons/core-free-icons';

import { keyAccess } from './access';
import { date, Icon, IconAction } from './common';
import { Badge } from './components/ui/badge';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import type { Key } from './data';
import { DataTable, type Column } from './DataTable';
import type { Props } from './Workspace';

function keyColumns(
  access: (item: Key) => string,
  revoke: (item: Key) => void,
): Column<Key>[] {
  return [
    {
      label: 'Key',
      value: (item) => item.name,
      cell: (item) => (
        <>
          <strong className="block max-w-[34cqw] whitespace-normal wrap-anywhere @4xl/table:max-w-xs">
            {item.name}
          </strong>
          <code className="data-sub">gyb_••••{item.tail}</code>
          <span className="data-sub @lg/table:hidden">{access(item)}</span>
        </>
      ),
    },
    {
      label: 'Access',
      className: 'hidden @lg/table:table-cell',
      value: access,
      cell: (item) => (
        <Badge
          variant={
            item.revoked
              ? 'secondary'
              : item.external || item.managed
                ? 'warning'
                : 'accent'
          }
        >
          {access(item)}
        </Badge>
      ),
    },
    {
      label: 'Today',
      className: 'tabular-nums',
      value: (item) => item.used,
      cell: (item) => (
        <>
          {item.used}{' '}
          <span className="text-muted-foreground">/ {item.daily}</span>
        </>
      ),
    },
    {
      label: 'Last used',
      className: 'hidden @2xl/table:table-cell',
      value: (item) => item.lastUsed,
      cell: (item) => date(item.lastUsed, true),
    },
    {
      label: 'Created',
      className: 'hidden @4xl/table:table-cell',
      value: (item) => item.created,
      cell: (item) => date(item.created),
    },
    {
      label: 'Actions',
      hideLabel: true,
      className: 'text-right',
      cell: (item) =>
        !item.revoked && (
          <IconAction
            icon={Delete02Icon}
            label={'Revoke ' + item.name}
            onClick={() => revoke(item)}
          />
        ),
    },
  ];
}
export function KeyTable({
  account,
  credit,
  models,
  buyer,
  revoke,
}: Props & {
  buyer: boolean;
  revoke: (item: Key) => void;
}) {
  const access = (item: Key) =>
    keyAccess(item, buyer, account.shared, credit, models?.data);
  return (
    <DataTable
      label="API keys"
      noun="keys"
      title="Your keys"
      rows={account.keys}
      rowKey={(item) => item.id}
      text={(item) => [item.name, item.tail, access(item)].join(' ')}
      filter={{
        label: 'Filter by state',
        items: [
          { label: 'All keys', value: '' },
          { label: 'Active', value: 'active' },
          { label: 'Revoked', value: 'revoked' },
        ],
        match: (item, state) => (state === 'revoked') === !!item.revoked,
      }}
      columns={keyColumns(access, revoke)}
      empty={
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Icon icon={Key01Icon} />
            </EmptyMedia>
            <EmptyTitle>Create your first key</EmptyTitle>
            <EmptyDescription>
              Use it to send requests from your app with the OpenAI SDK.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      }
    />
  );
}
