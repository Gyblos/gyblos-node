// Buyer-owned USDC key management uses shared forms and financial facts; no wallet keys enter the view.
import { useEffect, useState } from 'react';

import {
  BUYER_API_KEYS,
  type BuyerApiKeySummary,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import { usdcMint } from '../network/model';
import {
  usdcApiAmount as amount,
  USDC_API,
  USDC_API_ACTION,
  usdcApiKeyPreview,
  usdcApiNotice,
} from '../usdc-api-model';
import { x402Asset, x402BudgetInput } from '../x402-model';
import { AgentTools, toolNames, useAgentGuide } from './AgentTools';
import { AmountEditor } from './AmountEditor';
import { ApiKeyTable } from './ApiKeyTable';
import { BUTTON_VARIANT } from './constants';
import { CopyField, FormActions, FormField, FormInput } from './Form';
import { PlugsConnected } from './Icons';
import { StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Button } from './UI';
import { UsdcApiKeyDetails } from './UsdcApiKeyDetails';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import { WorkspaceLayout } from './WorkspaceLayout';

function keyLimit(value: string, scope: BuyerKeyScope) {
  try {
    return x402BudgetInput(value, scope);
  } catch {
    return null;
  }
}
const KEY_PRESETS = [
  { value: '0', label: 'Free only' },
  { value: '0.01', label: '0.01' },
  { value: '0.05', label: '0.05' },
  { value: '0.1', label: '0.1' },
  { value: '1', label: '1' },
];
function NewKey({
  suggested,
  create,
  disabled,
  scope,
}: {
  suggested: string;
  scope: BuyerKeyScope;
  create: (name: string, limit: string) => void;
  disabled: boolean;
}) {
  const [name, setName] = useState(suggested);
  const [limit, setLimit] = useState<string>(
    usdcMint(scope.mint) ? USDC_API.DEFAULT_LIMIT : '0',
  );
  const atomic = keyLimit(limit, scope);
  const valid =
    atomic !== null && !!name.trim() && name.length <= BUYER_API_KEYS.MAX_NAME;
  return (
    <section className="ui-section" aria-label="Create USDC API key">
      <div className="ui-form ui-form--limited">
        <FormField label="Name" htmlFor="usdc-key-name">
          <FormInput
            id="usdc-key-name"
            value={name}
            maxLength={BUYER_API_KEYS.MAX_NAME}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <AmountEditor
          id="usdc-key-limit"
          label="Limit for this key"
          unit={x402Asset(scope)}
          value={limit}
          onChange={setLimit}
          disabled={disabled}
          presets={KEY_PRESETS}
          parse={(value) => {
            const parsed = keyLimit(value, scope);
            return parsed === null ? null : BigInt(parsed);
          }}
          format={(value) => amount(String(value), scope).split(' ')[0] ?? ''}
          step={BigInt(keyLimit('0.01', scope) ?? '1')}
          error={
            atomic === null ? 'Enter an amount with up to 6 decimals.' : ''
          }
          help="Lifetime limit for this key. No automatic reset. Zero allows free models only."
        />
        <FormActions align="start">
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={disabled || !valid}
            onClick={() => {
              if (valid && atomic !== null) create(name.trim(), atomic);
            }}
          >
            Create API key
          </Button>
        </FormActions>
      </div>
    </section>
  );
}
function UsdcKeyContext({
  onPayments,
  scope,
}: {
  onPayments: () => void;
  scope: BuyerKeyScope | undefined;
}) {
  return (
    <>
      <section className="ui-context-section">
        <h3>Payment method</h3>
        <strong>{scope ? x402Asset(scope) : 'USDC'}</strong>
        <p className="ui-help-text">Each key has a lifetime limit.</p>
        <Button onClick={onPayments}>Spending limits</Button>
      </section>
      <section className="ui-context-section">
        <h3>Access</h3>
        <p className="ui-help-text">
          This computer. Keep Gyblos open. The key permission and consumption
          survive a restart.
        </p>
      </section>
    </>
  );
}
type KeyView = 'list' | 'detail' | 'new' | 'created';
export function UsdcApiKeys({
  onPayments,
  contextOpen,
  onCloseContext,
}: {
  onPayments: () => void;
  contextOpen: boolean;
  onCloseContext: () => void;
}) {
  const api = useUsdcApiKeys();
  const { state, run, busy, dismissCreated } = api;
  const snapshot = state.snapshot;
  const [view, setView] = useState<KeyView>('list');
  const [id, setId] = useState('');
  const guide = useAgentGuide(api);
  const key = snapshot?.keys.find((item) => item.id === id);
  const locked = busy || !!state.error || !!snapshot?.stopped;
  const notice = usdcApiNotice(state);
  useEffect(() => {
    if (view !== 'created') return;
    const createdId = id;
    return () => void dismissCreated(createdId);
  }, [view, id, dismissCreated]);
  const go = (next: KeyView, keyId: string) => {
    setId(keyId);
    setView(next);
  };
  const choose = (keyId: string) => {
    guide.setKey(keyId);
    setView('list');
    const panel = document.getElementById('preview-tool-guide');
    panel?.scrollIntoView({ block: 'nearest' });
    panel?.focus({ preventScroll: true });
  };
  const close = () => setView('list');
  const newDisabled =
    locked || (snapshot?.keys.length ?? 0) >= BUYER_API_KEYS.MAX_KEYS;
  return (
    <WorkspaceLayout
      context={
        <UsdcKeyContext onPayments={onPayments} scope={snapshot?.scope} />
      }
      contextOpen={contextOpen}
      onCloseContext={onCloseContext}
    >
      <div className="ui-connection-page">
        {!snapshot ? (
          <StatePanel
            title="Connect your USDC buyer"
            description="Start the local buyer to create API keys."
            action={<Button onClick={onPayments}>Open Billing</Button>}
          />
        ) : (
          <>
            {snapshot.stopped && (
              <StatePanel
                title="Spending needs review"
                description="Resolve the pending operation to use your keys."
                action={
                  <Button
                    onClick={() =>
                      void run({
                        action: USDC_API_ACTION.CHECK_PAYMENTS,
                      }).then((result) => {
                        if (!result || result.snapshot?.stopped) onPayments();
                      })
                    }
                  >
                    Review payments
                  </Button>
                }
              />
            )}
            <AgentTools
              guide={guide}
              snapshot={snapshot}
              url={state.url}
              locked={locked}
              newDisabled={newDisabled}
              onNew={() => setView('new')}
            />
            {snapshot.keys.length > 0 && (
              <ApiKeyTable
                snapshot={snapshot}
                locked={locked}
                newDisabled={newDisabled}
                onNew={() => setView('new')}
                onConnect={choose}
                onManage={(keyId) => go('detail', keyId)}
              />
            )}
            <MotionPresence>
              {view === 'new' && (
                <Modal
                  title={
                    guide.tool === 'other'
                      ? 'Create an API key'
                      : 'New API key for ' + toolNames[guide.tool]
                  }
                  close={close}
                >
                  <NewKey
                    suggested={
                      guide.tool === 'other' ? '' : toolNames[guide.tool]
                    }
                    scope={snapshot.scope}
                    disabled={locked}
                    create={(name, limitAtomic) => {
                      void run({
                        action: USDC_API_ACTION.CREATE,
                        name,
                        limitAtomic,
                      }).then((result) => {
                        const created = result?.snapshot?.keys.find(
                          (candidate) =>
                            !snapshot.keys.some(
                              (old) => old.id === candidate.id,
                            ),
                        );
                        if (created && !result?.error) {
                          guide.setKey(created.id);
                          go('created', created.id);
                        }
                      });
                    }}
                  />
                </Modal>
              )}
            </MotionPresence>
            <MotionPresence>
              {key && view === 'created' && (
                <Modal title="API key created" close={close}>
                  <KeyCreated
                    api={api}
                    keyStatus={key}
                    locked={locked}
                    onConnect={() => choose(key.id)}
                    onDone={close}
                  />
                </Modal>
              )}
            </MotionPresence>
            <MotionPresence>
              {key && view === 'detail' && (
                <Modal title={key.name} close={close}>
                  <UsdcApiKeyDetails
                    api={api}
                    id={key.id}
                    onConnect={() => choose(key.id)}
                  />
                </Modal>
              )}
            </MotionPresence>
          </>
        )}
        {notice && !guide.connection.error && <p role="alert">{notice}</p>}
      </div>
    </WorkspaceLayout>
  );
}

function KeyCreated({
  api,
  keyStatus,
  locked,
  onConnect,
  onDone,
}: {
  api: ReturnType<typeof useUsdcApiKeys>;
  keyStatus: BuyerApiKeySummary;
  locked: boolean;
  onConnect: () => void;
  onDone: () => void;
}) {
  const { state, run, busy } = api;
  return (
    <>
      <p className="ui-help-text">
        Copy the full key now. It can be copied only while this dialog is open,
        and for 10 minutes after creation. The key record keeps only a digest
        and the last four characters.
      </p>
      <CopyField
        id="usdc-created-key"
        label="API key"
        value={usdcApiKeyPreview(keyStatus)}
        actionLabel="Copy API key"
        disabled={busy || !state.copyable.includes(keyStatus.id)}
        onCopy={async () => {
          const result = await run({
            action: USDC_API_ACTION.COPY_KEY,
            id: keyStatus.id,
          });
          return !!result && !result.error;
        }}
      />
      <FormActions>
        <Button onClick={onDone}>Done</Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={locked}
          onClick={onConnect}
        >
          <PlugsConnected size={16} aria-hidden="true" />
          Connect a tool
        </Button>
      </FormActions>
    </>
  );
}
