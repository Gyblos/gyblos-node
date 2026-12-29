import { useEffect, useState, type ReactNode } from 'react';

import {
  AGENT_TOOLS,
  type AgentTool,
} from '@gyblos/node/agent-setup-constants';
import type {
  BuyerApiKeysSnapshot,
  BuyerApiKeySummary,
} from '@gyblos/protocol/buyer-api-keys';

import type { AgentSetupPreview } from '../agent-setup-model';
import { usdcApiAmount as amount, USDC_API_ACTION } from '../usdc-api-model';
import { CODE_LANGUAGE } from './code-highlight';
import { CodeBlock } from './CodeBlock';
import { BUTTON_VARIANT } from './constants';
import { Dropdown } from './Dropdown';
import { CopyField, FormActions } from './Form';
import { CaretDown, Check, Key, PlugsConnected, Plus } from './Icons';
import { Notice } from './Notice';
import { ServiceLogo } from './ServiceLogo';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, MenuItem } from './UI';
import type { useUsdcApiKeys } from './useUsdcApiKeys';

export const toolNames = {
  [AGENT_TOOLS.OPENCODE]: 'OpenCode',
  [AGENT_TOOLS.CODEX]: 'Codex',
  [AGENT_TOOLS.CLAUDE_CODE]: 'Claude Code',
  [AGENT_TOOLS.PI]: 'Pi',
  other: 'Other tools',
};
const connectedHint = {
  [AGENT_TOOLS.OPENCODE]:
    'Open OpenCode and choose a Gyblos model with /models.',
  [AGENT_TOOLS.CODEX]:
    'Start Codex with codex --profile gyblos-<model> for the model you want.',
  [AGENT_TOOLS.PI]: 'Open pi and choose a Gyblos model with /model.',
  [AGENT_TOOLS.CLAUDE_CODE]:
    'Start Claude Code with this command. Your usual Claude Code settings stay as they are.',
};
export type ToolChoice = AgentTool | 'other';
export type ConnectTarget = { id: string; tool: ToolChoice };
export const TOOL_CHOICES = [
  AGENT_TOOLS.CLAUDE_CODE,
  AGENT_TOOLS.CODEX,
  AGENT_TOOLS.OPENCODE,
  AGENT_TOOLS.PI,
  'other',
] as const;

export function toolOfKey(name: string): ToolChoice {
  return (
    TOOL_CHOICES.find(
      (tool) =>
        tool !== 'other' &&
        name.startsWith(toolNames[tool]) &&
        /^( \d+)?$/.test(name.slice(toolNames[tool].length)),
    ) ?? 'other'
  );
}

type Connection = { setup?: AgentSetupPreview; error?: string };
export type AgentGuide = ReturnType<typeof useAgentGuide>;

export function useAgentGuide(
  api: ReturnType<typeof useUsdcApiKeys>,
  target?: ConnectTarget,
) {
  const { state, run, busy } = api;
  const [guideId, setGuideId] = useState(target?.id ?? '');
  const [tool, setTool] = useState<ToolChoice>(
    target?.tool ?? AGENT_TOOLS.CLAUDE_CODE,
  );
  const [configured, setConfigured] = useState<ReadonlySet<ToolChoice>>(
    () => new Set(),
  );
  const [connection, setConnection] = useState<Connection>({});
  const active = state.snapshot?.keys.filter((item) => !item.revoked) ?? [];
  const key = active.find((item) => item.id === guideId) ?? active[0];
  useEffect(() => setConfigured(new Set()), [state.policyId, key?.id]);
  useEffect(() => setConnection({}), [tool, state.policyId, key?.id]);
  const mark = (choice: ToolChoice) =>
    setConfigured((current) => new Set(current).add(choice));
  return {
    tool,
    setTool,
    key,
    active,
    configured,
    connection,
    setKey: setGuideId,
    connectLocked:
      busy ||
      !!state.snapshot?.stopped ||
      (!!state.error && state.error !== connection.error),
    connect: (id: string, choice: AgentTool) =>
      void run({ action: USDC_API_ACTION.WRITE_AGENT, id, tool: choice }).then(
        (result) => {
          const setup =
            result?.setup?.tool === choice ? result.setup : undefined;
          if (setup && !result?.error) {
            mark(choice);
            setConnection({ setup });
          } else
            setConnection({
              error:
                result?.error ?? toolNames[choice] + ' could not be connected.',
            });
        },
      ),
    copyUrl: async (id: string) => {
      const result = await run({ action: USDC_API_ACTION.COPY_URL, id });
      const copied = !!result && !result.error;
      if (copied) mark('other');
      return copied;
    },
  };
}

export function AgentTools({
  guide,
  snapshot,
  url,
  locked,
  newDisabled,
  onNew,
}: {
  guide: AgentGuide;
  snapshot: BuyerApiKeysSnapshot;
  url: string | null;
  locked: boolean;
  newDisabled: boolean;
  onNew(): void;
}) {
  const { tool, key } = guide;
  const agent = tool === 'other' ? undefined : tool;
  return (
    <>
      <ToolGrid guide={guide} />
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
              {agent ? toolNames[agent] : 'Manual setup'}
            </h2>
            {!agent && (
              <small>
                OpenAI Chat Completions, Responses or Anthropic Messages.
              </small>
            )}
          </div>
        </header>
        <ol
          className="preview-steps"
          aria-label={'Steps to connect ' + toolNames[tool]}
        >
          <KeyStep
            guide={guide}
            snapshot={snapshot}
            newDisabled={newDisabled}
            onNew={onNew}
          />
          {key && agent && (
            <ConnectStep guide={guide} keyId={key.id} agent={agent} />
          )}
          {key && !agent && (
            <Step
              done={guide.configured.has('other')}
              icon={<PlugsConnected size={14} />}
            >
              <CopyField
                label="Base URL"
                id="preview-base-url"
                value={url ?? ''}
                actionLabel="Copy Base URL"
                disabled={!url || locked}
                onCopy={() => guide.copyUrl(key.id)}
              />
            </Step>
          )}
        </ol>
      </section>
    </>
  );
}

function ToolGrid({ guide }: { guide: AgentGuide }) {
  const { tool, setTool, configured } = guide;
  return (
    <section className="ui-section" aria-labelledby="preview-tools-heading">
      <div className="preview-section-intro">
        <h2 id="preview-tools-heading">Choose your coding tool</h2>
        <small className="ui-help-text">
          It sends requests to Gyblos on this computer and pays inside its
          key&apos;s limit.
        </small>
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
            {configured.has(choice) && (
              <Tag tone={TONE.SUCCESS} dot>
                Configured
              </Tag>
            )}
          </button>
        ))}
      </div>
    </section>
  );
}

function Step({
  done,
  icon,
  children,
}: {
  done: boolean;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <li data-done={done}>
      <span aria-hidden="true">
        {done ? <Check size={13} weight="bold" /> : icon}
      </span>
      <div>{children}</div>
    </li>
  );
}

function KeyChoice({
  guide,
  selected: guideKey,
  snapshot,
}: {
  guide: AgentGuide;
  selected: BuyerApiKeySummary;
  snapshot: BuyerApiKeysSnapshot;
}) {
  return (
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
          guide.active.map((item) => (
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
                guide.setKey(item.id);
                close();
              }}
            />
          ))
        }
      </Dropdown>
      <span className="ui-help-text">
        {amount(guideKey.spentAtomic, snapshot.scope).split(' ')[0]} /{' '}
        {amount(guideKey.limitAtomic, snapshot.scope)} used
      </span>
    </div>
  );
}

function ConnectStep({
  guide,
  keyId,
  agent,
}: {
  guide: AgentGuide;
  keyId: string;
  agent: AgentTool;
}) {
  const { setup, error } = guide.connection;
  return (
    <Step done={!!setup} icon={<PlugsConnected size={14} />}>
      {setup ? (
        <>
          <strong role="status">Configured</strong>
          <span>{connectedHint[agent]}</span>
          {setup.command && (
            <CodeBlock
              language={CODE_LANGUAGE.SHELL}
              title="Start Claude Code"
              code={setup.command}
            />
          )}
          <p className="ui-help-text">
            Settings: {setup.path}, key file: {setup.keyFile}
          </p>
        </>
      ) : (
        <small>
          {agent === AGENT_TOOLS.CLAUDE_CODE
            ? 'Uses separate Claude Code settings. Your API key stays in a private file on this computer.'
            : 'Adds Gyblos to ' +
              toolNames[agent] +
              '. Your API key stays in a private file on this computer.'}
        </small>
      )}
      {error && <Notice tone={TONE.DANGER}>{error}</Notice>}
      <FormActions align="start">
        <Button
          variant={setup ? undefined : BUTTON_VARIANT.PRIMARY}
          disabled={guide.connectLocked}
          onClick={() => guide.connect(keyId, agent)}
        >
          <PlugsConnected size={16} aria-hidden="true" />
          {setup ? 'Connect again' : 'Connect ' + toolNames[agent]}
        </Button>
      </FormActions>
    </Step>
  );
}

function KeyStep({
  guide,
  snapshot,
  newDisabled,
  onNew,
}: {
  guide: AgentGuide;
  snapshot: BuyerApiKeysSnapshot;
  newDisabled: boolean;
  onNew(): void;
}) {
  const { key } = guide;
  const agent = guide.tool !== 'other';
  return (
    <Step done={!!key} icon={<Key size={14} />}>
      {!key && <small>Each key has its own USDC limit.</small>}
      {key && <KeyChoice guide={guide} selected={key} snapshot={snapshot} />}
      {!agent && (
        <small>
          The full key can be copied only when it is created. Create a new one
          if you no longer have it.
        </small>
      )}
      {(!key || !agent) && (
        <FormActions align="start">
          <Button
            variant={key ? undefined : BUTTON_VARIANT.PRIMARY}
            disabled={newDisabled}
            onClick={onNew}
          >
            <Plus size={16} aria-hidden="true" />
            Create API key
          </Button>
        </FormActions>
      )}
    </Step>
  );
}
