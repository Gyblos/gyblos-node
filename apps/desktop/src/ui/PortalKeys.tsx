import { Plus, ShareNetwork, Trash } from '@phosphor-icons/react';
import { useState } from 'react';

import { REMOTE_ACCESS_STATE } from '../remote-access-model';
import { usdcApiAmount as amount, USDC_API_ACTION } from '../usdc-api-model';
import { BUTTON_VARIANT } from './constants';
import { DataCell, TableRow } from './DataTable';
import { FormActions } from './Form';
import { StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import type { PortalKeysController } from './Portal';
import { PortalReviewPanel, useRemoteAccess } from './portal-shared';
import {
  HandoffOffline,
  HandoffOnline,
  NewKeyModal,
  SessionCopy,
  type KeyEntry,
  type KeyScope,
} from './PortalKeysModals';
import { ScrollTable } from './ScrollTable';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, IconButton, PagePanel } from './UI';
import { RevokeConfirmation } from './UsdcApiKeyDetails';

function KeyRow({
  item,
  scope,
  copyable,
  locked,
  copyKey,
  open,
}: {
  item: KeyEntry;
  scope: KeyScope;
  copyable: boolean;
  locked: boolean;
  copyKey: (id: string) => Promise<boolean>;
  open: (view: 'share' | 'revoke', item: KeyEntry) => void;
}) {
  return (
    <TableRow
      role="row"
      className={item.revoked ? 'portal-key-revoked' : undefined}
    >
      <DataCell label="Holder">
        <div className="portal-table-identity">
          <strong className="portal-key-name">{item.name}</strong>
        </div>
      </DataCell>
      <DataCell label="API key">
        {!item.revoked && copyable ? (
          <SessionCopy copy={() => copyKey(item.id)} disabled={locked} />
        ) : (
          <span className="ui-help-text">—</span>
        )}
      </DataCell>
      <DataCell label="State">
        {item.revoked ? (
          <Tag tone={TONE.NEUTRAL}>Revoked</Tag>
        ) : (
          <Tag tone={TONE.SUCCESS} dot>
            Active
          </Tag>
        )}
      </DataCell>
      <DataCell label="Spending limit">
        <div className="portal-table-identity">
          <strong>{amount(item.limitAtomic, scope)}</strong>
          <small className="portal-key-used">
            {amount(item.spentAtomic, scope).split(' ')[0]} used
          </small>
        </div>
      </DataCell>
      <DataCell label="Actions">
        {!item.revoked && (
          <div className="ui-inline-actions">
            <IconButton
              label={'Hand off ' + item.name}
              disabled={locked}
              onClick={() => open('share', item)}
            >
              <ShareNetwork size={14} aria-hidden="true" />
            </IconButton>
            <IconButton
              label={'Revoke ' + item.name}
              disabled={locked}
              onClick={() => open('revoke', item)}
            >
              <Trash size={14} aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </DataCell>
    </TableRow>
  );
}
function EmptyKeys({
  locked,
  onCreate,
}: {
  locked: boolean;
  onCreate: () => void;
}) {
  return (
    <div className="portal-empty">
      <p>
        No keys yet. Create one for each person, team, agent or backend that
        should reach your models — each with its own spending limit.
      </p>
      <FormActions align="start">
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={locked}
          onClick={onCreate}
        >
          <Plus size={16} />
          Create access key
        </Button>
      </FormActions>
    </div>
  );
}
function KeysInventory({
  ordered,
  revokedCount,
  scope,
  copyable,
  locked,
  copyKey,
  open,
  onCreate,
}: {
  ordered: KeyEntry[];
  revokedCount: number;
  scope: KeyScope;
  copyable: (id: string) => boolean;
  locked: boolean;
  copyKey: (id: string) => Promise<boolean>;
  open: (view: 'share' | 'revoke', item: KeyEntry) => void;
  onCreate: () => void;
}) {
  return (
    <section
      className="ui-section portal-keys-inventory"
      aria-labelledby="portal-keys-title"
    >
      <div className="ui-section-title">
        <h2 id="portal-keys-title">Keys</h2>
        {ordered.length > 0 && (
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={locked}
            onClick={onCreate}
          >
            <Plus size={16} />
            Create access key
          </Button>
        )}
      </div>
      <p className="ui-help-text">
        Each key names who holds it: a person, your team, your agents or a
        backend you run. Usage counts come from this computer's ledger. Whoever
        holds a key can spend up to its limit while sharing is on.
      </p>
      {ordered.length === 0 && (
        <EmptyKeys locked={locked} onCreate={onCreate} />
      )}
      {ordered.length > 0 && (
        <ScrollTable
          regionLabel="Access keys"
          resetKey="portal-keys"
          caption="Access keys and who holds them"
          headings={['Holder', 'API key', 'State', 'Spending limit', 'Actions']}
        >
          {ordered.map((item) => (
            <KeyRow
              key={item.id}
              item={item}
              scope={scope}
              copyable={copyable(item.id)}
              locked={locked}
              copyKey={copyKey}
              open={open}
            />
          ))}
        </ScrollTable>
      )}
      {revokedCount > 0 && (
        <p className="ui-help-text">
          Revoked keys stay listed while a reservation is pending; once settled
          they retire into the ledger's aggregate retired totals.
        </p>
      )}
    </section>
  );
}
type KeysView = 'list' | 'new' | 'share' | 'revoke';
function KeysModals({
  view,
  target,
  scope,
  snapshot,
  online,
  locked,
  close,
  run,
  copyKey,
  copyable,
  remote,
  onCreated,
}: {
  view: KeysView;
  target: KeyEntry | undefined;
  scope: KeyScope;
  snapshot: NonNullable<PortalKeysController['state']['snapshot']>;
  online: boolean;
  locked: boolean;
  close: () => void;
  run: PortalKeysController['run'];
  copyKey: (id: string) => Promise<boolean>;
  copyable: (id: string) => boolean;
  remote: ReturnType<typeof useRemoteAccess>;
  onCreated: (id: string, share: boolean) => void;
}) {
  return (
    <>
      <MotionPresence>
        {view === 'new' && (
          <NewKeyModal
            scope={scope}
            snapshot={snapshot}
            online={online}
            locked={locked}
            close={close}
            run={run}
            onCreated={onCreated}
          />
        )}
      </MotionPresence>
      <MotionPresence>
        {target && view === 'revoke' && !target.revoked && (
          <RevokeConfirmation id={target.id} close={close} run={run} />
        )}
      </MotionPresence>
      <MotionPresence>
        {target && view === 'share' && !target.revoked && (
          <Modal title={'Hand off ' + target.name} close={close}>
            {online ? (
              <>
                <HandoffOnline
                  item={target}
                  scope={scope}
                  remote={remote}
                  copyable={copyable(target.id)}
                  locked={locked}
                  copyKey={copyKey}
                />
                <FormActions>
                  <Button variant={BUTTON_VARIANT.PRIMARY} onClick={close}>
                    Done
                  </Button>
                </FormActions>
              </>
            ) : (
              <HandoffOffline close={close} />
            )}
          </Modal>
        )}
      </MotionPresence>
    </>
  );
}
export function PortalKeys({
  keys: controller,
}: {
  keys: PortalKeysController;
}) {
  const { state, run, busy } = controller;
  const remote = useRemoteAccess();
  const [view, setView] = useState<KeysView>('list');
  const [id, setId] = useState('');
  const snapshot = state.snapshot;
  const scope = snapshot?.scope;
  const keys = snapshot?.keys ?? [];
  const key = keys.find((item) => item.id === id);
  const locked = busy || !!state.error || !!snapshot?.blocked;
  const online = remote.status?.state === REMOTE_ACCESS_STATE.ONLINE;
  const active = keys
    .filter((item) => !item.revoked)
    .sort((first, second) => first.name.localeCompare(second.name));
  const revoked = keys.filter((item) => item.revoked);
  const ordered = [...active, ...revoked];
  const close = () => setView('list');
  const open = (next: KeysView, item: KeyEntry) => {
    setId(item.id);
    setView(next);
  };
  const copyKey = async (target: string) => {
    const result = await run({ action: USDC_API_ACTION.COPY_KEY, id: target });
    return !!result && !result.error;
  };
  if (!scope || !snapshot)
    return (
      <PagePanel>
        <div className="portal-page">
          <StatePanel
            title="Connect your USDC buyer"
            description="Start the local buyer in Solo mode to create and review access keys."
          />
        </div>
      </PagePanel>
    );
  return (
    <PagePanel>
      <div className="portal-page">
        {snapshot.blocked && <PortalReviewPanel run={run} />}
        <KeysInventory
          ordered={ordered}
          revokedCount={revoked.length}
          scope={scope}
          copyable={(target) => state.copyable.includes(target)}
          locked={locked}
          copyKey={copyKey}
          open={open}
          onCreate={() => setView('new')}
        />
        <KeysModals
          view={view}
          target={key}
          scope={scope}
          snapshot={snapshot}
          online={online}
          locked={locked}
          close={close}
          run={run}
          copyKey={copyKey}
          copyable={(targetId) => state.copyable.includes(targetId)}
          remote={remote}
          onCreated={(createdId, share) => {
            setId(createdId);
            setView(share ? 'share' : 'list');
          }}
        />
        {state.error && <p role="alert">{state.error}</p>}
      </div>
    </PagePanel>
  );
}
