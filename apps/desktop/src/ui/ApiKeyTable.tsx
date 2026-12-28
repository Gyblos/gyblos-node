import type { BuyerApiKeysSnapshot } from '@gyblos/protocol/buyer-api-keys';

import { usdcApiAmount as amount, usdcApiKeyPreview } from '../usdc-api-model';
import { toolNames, toolOfKey } from './AgentTools';
import { DataCell, TableRow } from './DataTable';
import { GearSix, LinkSimple } from './Icons';
import { ScrollTable } from './ScrollTable';
import { ServiceLogo } from './ServiceLogo';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { IconButton } from './UI';

const HEADINGS = ['Name', 'API key', 'Used', 'Limit', 'Actions'];

function UsedAmount({
  item,
  scope,
}: {
  item: BuyerApiKeysSnapshot['keys'][number];
  scope: BuyerApiKeysSnapshot['scope'];
}) {
  return (
    <span className="key-used">
      {amount(item.spentAtomic, scope).split(' ')[0]}
      {item.limitAtomic !== '0' && (
        <progress
          aria-label={'Limit used by ' + item.name}
          max={Number(item.limitAtomic)}
          value={Number(item.spentAtomic)}
        />
      )}
    </span>
  );
}

export function ApiKeyTable({
  snapshot,
  locked,
  onConnect,
  onManage,
}: {
  snapshot: BuyerApiKeysSnapshot;
  locked: boolean;
  onConnect(id: string): void;
  onManage(id: string): void;
}) {
  return (
    <section className="ui-section key-page-table">
      <ScrollTable
        regionLabel="API key list"
        resetKey="keys"
        caption="API keys"
        headings={HEADINGS}
      >
        {snapshot.keys.map((item) => (
          <TableRow role="row" key={item.id}>
            <DataCell label="Name">
              <div className="key-identity">
                <span className="preview-tool-logo">
                  <ServiceLogo service={toolNames[toolOfKey(item.name)]} />
                </span>
                <strong>{item.name}</strong>
                {item.revoked && (
                  <Tag tone={TONE.NEUTRAL} dot>
                    Revoked
                  </Tag>
                )}
                {!item.revoked &&
                  item.limitAtomic !== '0' &&
                  item.spentAtomic === item.limitAtomic && (
                    <Tag tone={TONE.NEUTRAL} dot>
                      Limit reached
                    </Tag>
                  )}
              </div>
            </DataCell>
            <DataCell label="API key">
              <code>{usdcApiKeyPreview(item)}</code>
            </DataCell>
            <DataCell label="Used">
              <UsedAmount item={item} scope={snapshot.scope} />
            </DataCell>
            <DataCell label="Limit">
              <span className="key-limit">
                {item.limitAtomic === '0'
                  ? 'Free only'
                  : amount(item.limitAtomic, snapshot.scope)}
              </span>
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
