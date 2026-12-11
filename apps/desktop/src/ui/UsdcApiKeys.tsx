import {
  CaretDown,
  Check,
  GearSix,
  Key,
  LinkSimple,
  PlugsConnected,
  Plus,
} from '@phosphor-icons/react';
// Buyer-owned USDC key management uses shared forms and financial facts; no wallet keys enter the view.
import { useEffect, useState, type ReactNode } from 'react';

import {
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';
import {
  BUYER_API_KEYS,
  type BuyerApiKeySummary,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import type { AgentSetupPreview } from '../agent-setup-model';
import { usdcMint } from '../network/model';
import {
  usdcApiAmount as amount,
  USDC_AGENT_ERRORS,
  USDC_API,
  USDC_API_ACTION,
  usdcApiKeyPreview,
} from '../usdc-api-model';
import { x402Asset, x402BudgetInput } from '../x402-model';
import { AmountEditor } from './AmountEditor';
import { CODE_LANGUAGE } from './code-highlight';
import { CodeBlock } from './CodeBlock';
import { BUTTON_VARIANT } from './constants';
import { DataCell, TableRow } from './DataTable';
import { Dropdown } from './Dropdown';
import { CopyField, FormActions, FormField, FormInput } from './Form';
import { StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { ScrollTable } from './ScrollTable';
import { ServiceLogo } from './ServiceLogo';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Badge, Button, IconButton, MenuItem } from './UI';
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
  create,
  disabled,
  scope,
}: {
  scope: BuyerKeyScope;
  create: (name: string, limit: string) => void;
  disabled: boolean;
}) {
  const [name, setName] = useState('');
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
          This computer · Keep Gyblos open. The key permission and consumption
          survive a restart.
        </p>
      </section>
    </>
  );
}
const toolNames = {
  [AGENT_TOOLS.OPENCODE]: 'OpenCode',
  [AGENT_TOOLS.CODEX]: 'Codex',
  [AGENT_TOOLS.CLAUDE_CODE]: 'Claude Code',
  [AGENT_TOOLS.PI]: 'Pi',
  other: 'Other tools',
};
const connectedHint = {
  [AGENT_TOOLS.OPENCODE]:
    'Done. Open OpenCode and choose a Gyblos model with /models.',
  [AGENT_TOOLS.CODEX]: 'Done. Start Codex with codex --profile gyblos.',
  [AGENT_TOOLS.PI]: 'Done. Open pi and choose a Gyblos model with /model.',
  [AGENT_TOOLS.CLAUDE_CODE]:
    'Done. Start Claude Code with this command. Your usual Claude Code settings stay as they are.',
};
type ToolChoice = AgentTool | 'other';
const TOOL_CHOICES = [
  AGENT_TOOLS.OPENCODE,
  AGENT_TOOLS.CLAUDE_CODE,
  AGENT_TOOLS.CODEX,
  AGENT_TOOLS.PI,
  'other',
] as const;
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
  const [guideId, setGuideId] = useState('');
  const [tool, setTool] = useState<ToolChoice>(AGENT_TOOLS.OPENCODE);
  const [configured, setConfigured] = useState<ReadonlySet<ToolChoice>>(
    () => new Set(),
  );
  const [connection, setConnection] = useState<{
    setup?: AgentSetupPreview;
    error?: string;
  }>({});
  const agent = tool === 'other' ? undefined : tool;

  const key = snapshot?.keys.find((item) => item.id === id);
  const active = snapshot?.keys.filter((item) => !item.revoked) ?? [];
  const guideKey = active.find((item) => item.id === guideId) ?? active[0];
  const locked = busy || !!state.error || !!snapshot?.blocked;
  const connectLocked =
    busy ||
    !!snapshot?.blocked ||
    (!!state.error && state.error !== connection.error);
  useEffect(() => setConfigured(new Set()), [state.policyId, guideKey?.id]);
  useEffect(() => setConnection({}), [tool, state.policyId, guideKey?.id]);
  useEffect(() => {
    if (view !== 'created') return;
    const createdId = id;
    return () => void dismissCreated(createdId);
  }, [view, id, dismissCreated]);
  const go = (next: KeyView, keyId: string) => {
    setId(keyId);
    setView(next);
  };
  const markConfigured = (choice: ToolChoice) =>
    setConfigured((current) => new Set(current).add(choice));
  const connect = (keyId: string, choice: AgentTool) =>
    void run({
      action: USDC_API_ACTION.WRITE_AGENT,
      id: keyId,
      tool: choice,
    }).then((result) => {
      const setup = result?.setup?.tool === choice ? result.setup : undefined;
      if (setup && !result?.error) {
        markConfigured(choice);
        setConnection({ setup });
      } else
        setConnection({
          error:
            result?.error ?? toolNames[choice] + ' could not be connected.',
        });
    });
  const choose = (keyId: string) => {
    setGuideId(keyId);
    setView('list');
    const guide = document.getElementById('preview-tool-guide');
    guide?.scrollIntoView({ block: 'nearest' });
    guide?.focus({ preventScroll: true });
  };
  const close = () => setView('list');
  const newDisabled =
    locked || (snapshot?.keys.length ?? 0) >= BUYER_API_KEYS.MAX_KEYS;
  const newButton = snapshot?.keys.length ? (
    <IconButton
      label="New API key"
      disabled={newDisabled}
      onClick={() => setView('new')}
    >
      <Plus size={18} />
    </IconButton>
  ) : (
    <Button
      variant={BUTTON_VARIANT.PRIMARY}
      disabled={newDisabled}
      onClick={() => setView('new')}
    >
      <Plus size={16} />
      Create your first API key
    </Button>
  );
  const done = (value: boolean, icon: ReactNode) => (
    <span aria-hidden="true">
      {value ? <Check size={13} weight="bold" /> : icon}
    </span>
  );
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
            {snapshot.blocked && (
              <StatePanel
                title="Spending needs review"
                description="Resolve the pending operation to use your keys."
                action={
                  <Button
                    onClick={() =>
                      void run({
                        action: USDC_API_ACTION.CHECK_PAYMENTS,
                      }).then((result) => {
                        if (!result || result.snapshot?.blocked) onPayments();
                      })
                    }
                  >
                    Review payments
                  </Button>
                }
              />
            )}
            <section className="ui-section">
              <div className="ui-section-title">
                <h2>API keys</h2>
                {newButton}
              </div>
              <p className="ui-help-text">
                One key per tool or computer. Each key has its own limit; usage
                and spending for every key are in Usage and Billing.
              </p>
              {snapshot.keys.length > 0 && (
                <ScrollTable
                  regionLabel="API key list"
                  resetKey="keys"
                  caption="API keys"
                  headings={[
                    'Name',
                    'API key',
                    'State',
                    'Used / limit',
                    'Actions',
                  ]}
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
                        <Tag
                          tone={item.revoked ? TONE.NEUTRAL : TONE.SUCCESS}
                          dot
                        >
                          {item.revoked ? 'Revoked' : 'Active'}
                        </Tag>
                      </DataCell>
                      <DataCell label="Used / limit">
                        {amount(item.spentAtomic, snapshot.scope).split(' ')[0]}{' '}
                        / {amount(item.limitAtomic, snapshot.scope)}
                      </DataCell>
                      <DataCell label="Actions">
                        <div className="ui-inline-actions">
                          {!item.revoked && (
                            <IconButton
                              label={'Connect a tool with ' + item.name}
                              disabled={locked}
                              onClick={() => choose(item.id)}
                            >
                              <LinkSimple size={14} aria-hidden="true" />
                            </IconButton>
                          )}
                          <IconButton
                            label={'Manage ' + item.name}
                            onClick={() => go('detail', item.id)}
                          >
                            <GearSix size={14} aria-hidden="true" />
                          </IconButton>
                        </div>
                      </DataCell>
                    </TableRow>
                  ))}
                </ScrollTable>
              )}
            </section>
            <section
              className="ui-section"
              aria-labelledby="preview-tools-heading"
            >
              <div className="preview-section-intro">
                <h2 id="preview-tools-heading">Connect a tool</h2>
                <p className="ui-help-text">
                  Pick a tool and a key. The tool sends requests to Gyblos on
                  this computer and pays inside that key&apos;s limit.
                </p>
              </div>
              <div
                className="preview-tool-grid"
                role="group"
                aria-label="Choose a tool"
              >
                {TOOL_CHOICES.map((choice) => (
                  <button
                    type="button"
                    key={choice}
                    className="preview-tool-card"
                    aria-pressed={tool === choice}
                    onClick={() => setTool(choice)}
                  >
                    <span className="preview-tool-logo">
                      <ServiceLogo service={toolNames[choice]} />
                    </span>
                    <strong>{toolNames[choice]}</strong>
                    <Tag
                      tone={
                        configured.has(choice) ? TONE.SUCCESS : TONE.NEUTRAL
                      }
                      dot={configured.has(choice)}
                    >
                      {configured.has(choice) ? 'Configured' : 'Not set up'}
                    </Tag>
                  </button>
                ))}
              </div>
            </section>
            <section
              id="preview-tool-guide"
              className="preview-tool-guide"
              tabIndex={-1}
              aria-labelledby="preview-guide-heading"
            >
              <header>
                <span className="preview-tool-logo">
                  <ServiceLogo service={toolNames[tool]} />
                </span>
                <div>
                  <h2 id="preview-guide-heading">
                    {tool === 'other'
                      ? 'Connect another tool'
                      : 'Set up ' + toolNames[tool]}
                  </h2>
                  <small>
                    {tool === 'other'
                      ? 'Any tool that speaks OpenAI Chat Completions, Responses or Anthropic Messages.'
                      : 'Two steps. The key stays on this computer.'}
                  </small>
                </div>
              </header>
              <ol
                className="preview-steps"
                aria-label={'Steps to connect ' + toolNames[tool]}
              >
                {agent ? (
                  <li data-done={!!guideKey}>
                    {done(!!guideKey, <Key size={14} />)}
                    <div>
                      <strong>Choose an API key</strong>
                      <small>Each key has its own USDC limit.</small>
                      {guideKey ? (
                        <div className="preview-guide-key">
                          <Dropdown
                            label={`API key: ${guideKey.name}`}
                            className="preview-guide-key-trigger"
                            trigger={
                              <>
                                <Key size={14} aria-hidden="true" />
                                <span>{guideKey.name}</span>
                                <CaretDown size={12} aria-hidden="true" />
                              </>
                            }
                          >
                            {(close) =>
                              active.map((item) => (
                                <MenuItem
                                  key={item.id}
                                  role="menuitemradio"
                                  checked={item.id === guideKey.id}
                                  label={item.name}
                                  detail={`${amount(item.spentAtomic, snapshot.scope).split(' ')[0]} / ${amount(item.limitAtomic, snapshot.scope)} used`}
                                  trailing={
                                    item.id === guideKey.id ? (
                                      <Check size={14} aria-hidden="true" />
                                    ) : undefined
                                  }
                                  onClick={() => {
                                    setGuideId(item.id);
                                    close();
                                  }}
                                />
                              ))
                            }
                          </Dropdown>
                          <span className="ui-help-text">
                            {
                              amount(
                                guideKey.spentAtomic,
                                snapshot.scope,
                              ).split(' ')[0]
                            }{' '}
                            / {amount(guideKey.limitAtomic, snapshot.scope)}{' '}
                            used
                          </span>
                        </div>
                      ) : (
                        <FormActions align="start">
                          <Button
                            variant={BUTTON_VARIANT.PRIMARY}
                            disabled={newDisabled}
                            onClick={() => setView('new')}
                          >
                            <Plus size={16} />
                            Create an API key
                          </Button>
                        </FormActions>
                      )}
                    </div>
                  </li>
                ) : (
                  <li>
                    {done(false, <Key size={14} />)}
                    <div>
                      <strong>Create an API key</strong>
                      <small>
                        Copy the full key when it is created. It is not shown
                        again.
                      </small>
                      <FormActions align="start">
                        <Button
                          variant={BUTTON_VARIANT.PRIMARY}
                          disabled={newDisabled}
                          onClick={() => setView('new')}
                        >
                          <Plus size={16} />
                          Create an API key
                        </Button>
                      </FormActions>
                    </div>
                  </li>
                )}
                {agent && (
                  <li data-done={!!connection.setup}>
                    {done(!!connection.setup, <PlugsConnected size={14} />)}
                    <div>
                      <strong>{'Connect ' + toolNames[agent]}</strong>
                      <small>
                        {agent === AGENT_TOOLS.CLAUDE_CODE
                          ? 'Gyblos saves its own Claude Code settings and keeps the key in a private file that only you can read.'
                          : 'Gyblos adds itself to ' +
                            toolNames[agent] +
                            ' and keeps the key in a private file that only you can read.'}
                      </small>
                      {connection.setup && (
                        <>
                          <Notice tone={TONE.SUCCESS}>
                            {connectedHint[agent]}
                          </Notice>
                          {connection.setup.command && (
                            <CodeBlock
                              language={CODE_LANGUAGE.SHELL}
                              title="Start Claude Code"
                              code={connection.setup.command}
                            />
                          )}
                          <p className="ui-help-text">
                            Settings: {connection.setup.path} · Key file:{' '}
                            {connection.setup.keyFile}
                          </p>
                        </>
                      )}
                      {connection.error && (
                        <Notice tone={TONE.DANGER}>{connection.error}</Notice>
                      )}
                      {guideKey && (
                        <FormActions align="start">
                          <Button
                            variant={
                              connection.setup
                                ? undefined
                                : BUTTON_VARIANT.PRIMARY
                            }
                            disabled={connectLocked}
                            onClick={() => connect(guideKey.id, agent)}
                          >
                            <PlugsConnected size={16} aria-hidden="true" />
                            {connection.setup
                              ? 'Connect again'
                              : 'Connect ' + toolNames[agent]}
                          </Button>
                        </FormActions>
                      )}
                    </div>
                  </li>
                )}
                {!agent && (
                  <li data-done={configured.has('other')}>
                    {done(
                      configured.has('other'),
                      <PlugsConnected size={14} />,
                    )}
                    <div>
                      <strong>Copy the Base URL</strong>
                      <small>Use it as the OpenAI or Anthropic base URL.</small>
                      <CopyField
                        label="Base URL"
                        id="preview-base-url"
                        value={state.url ?? ''}
                        actionLabel="Copy Base URL"
                        disabled={!state.url || locked || !guideKey}
                        onCopy={() => {
                          if (!guideKey) return;
                          void run({
                            action: USDC_API_ACTION.COPY_URL,
                            id: guideKey.id,
                          }).then((result) => {
                            if (result && !result.error)
                              markConfigured('other');
                          });
                        }}
                      />
                    </div>
                  </li>
                )}
              </ol>
            </section>
            <MotionPresence>
              {view === 'new' && (
                <Modal title="Create an API key" close={close}>
                  <NewKey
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
                          setGuideId(created.id);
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
        {state.error && !connection.error && <p role="alert">{state.error}</p>}
        {state.keyFileUnsaved && (
          <p role="alert">{USDC_AGENT_ERRORS.KEY_UNSAVED}</p>
        )}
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
        onCopy={() => {
          void run({ action: USDC_API_ACTION.COPY_KEY, id: keyStatus.id });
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
