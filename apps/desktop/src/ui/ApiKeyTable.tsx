import type { BuyerApiKeysSnapshot } from '@gyblos/protocol/buyer-api-keys';

import { usdcApiAmount as amount, usdcApiKeyPreview } from '../usdc-api-model';
import { DataCell, TableRow } from './DataTable';
import { GearSix, LinkSimple, Plus } from './Icons';
import { ScrollTable } from './ScrollTable';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { IconButton } from './UI';

const HEADINGS = ['Name', 'API key', 'State', 'Used / limit', 'Actions'];

export function ApiKeyTable({
  snapshot,
  locked,
  newDisabled,
  onNew,
  onConnect,
  onManage,
}: {
  snapshot: BuyerApiKeysSnapshot;
  locked: boolean;
  newDisabled: boolean;
  onNew(): void;
  onConnect(id: string): void;
  onManage(id: string): void;
}) {
  return (
    <section className="ui-section">
      <div className="ui-section-title">
        <h2>API keys</h2>
        <IconButton label="New API key" disabled={newDisabled} onClick={onNew}>
          <Plus size={18} />
        </IconButton>
      </div>
      <ScrollTable
        regionLabel="API key list"
        resetKey="keys"
        caption="API keys"
        headings={HEADINGS}
      >
        {snapshot.keys.map((item) => (
          <TableRow role="row" key={item.id}>
            <DataCell label="Name">
              <div className="preview-table-identity">
                <strong>{item.name}</strong>
              </div>
            </DataCell>
            <DataCell label="API key">
              <code>{usdcApiKeyPreview(item)}</code>
            </DataCell>
            <DataCell label="State">
              <Tag tone={item.revoked ? TONE.NEUTRAL : TONE.SUCCESS} dot>
                {item.revoked ? 'Revoked' : 'Active'}
              </Tag>
            </DataCell>
            <DataCell label="Used / limit">
              {amount(item.spentAtomic, snapshot.scope).split(' ')[0]} /{' '}
              {amount(item.limitAtomic, snapshot.scope)}
            </DataCell>
            <DataCell label="Actions">
              <div className="ui-inline-actions">
                {!item.revoked && (
                  <IconButton
                    label={'Connect a tool with ' + item.name}
                    disabled={locked}
                    onClick={() => onConnect(item.id)}
                  >
                    <LinkSimple size={14} aria-hidden="true" />
                  </IconButton>
                )}
                <IconButton
                  label={'Manage ' + item.name}
                  onClick={() => onManage(item.id)}
                >
                  <GearSix size={14} aria-hidden="true" />
                </IconButton>
              </div>
            </DataCell>
          </TableRow>
        ))}
      </ScrollTable>
    </section>
  );
}
