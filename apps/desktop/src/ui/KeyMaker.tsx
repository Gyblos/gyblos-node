import { useId, useState, type ReactNode } from 'react';

import { AGENT_TOOLS } from '@gyblos/node/agent-setup-constants';
import {
  BUYER_API_KEYS,
  type BuyerApiKeysSnapshot,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import { usdcMint } from '../network/model';
import { usdcApiAmount as amount, USDC_API } from '../usdc-api-model';
import { x402Asset, x402BudgetInput } from '../x402-model';
import { TOOL_CHOICES, toolNames, type ToolChoice } from './AgentTools';
import { BUTTON_VARIANT } from './constants';
import { FormField, FormInput } from './Form';
import { KeyCard } from './KeyCard';
import { ServiceLogo } from './ServiceLogo';
import { Button } from './UI';

const FREE_ONLY = '0';
const KEY_PRESETS = [
  { value: FREE_ONLY, label: 'Free only' },
  { value: '0.1', label: '0.10' },
  { value: '1', label: '1' },
  { value: '5', label: '5' },
] as const;
const OTHER_NAME = 'My app';
const HIDDEN_LENGTH = 24;

function keyLimit(value: string, scope: BuyerKeyScope) {
  try {
    return x402BudgetInput(value, scope);
  } catch {
    return null;
  }
}
export function suggestedName(
  tool: ToolChoice,
  keys: readonly { name: string }[],
) {
  const base = tool === 'other' ? OTHER_NAME : toolNames[tool];
  const used = new Set(keys.map((key) => key.name));
  if (!used.has(base)) return base;
  let next = 2;
  while (used.has(`${base} ${next}`)) next += 1;
  return `${base} ${next}`;
}
export function limitText(atomic: string | null, scope: BuyerKeyScope) {
  if (atomic === null) return 'No limit set';
  return atomic === FREE_ONLY
    ? 'Free models only'
    : 'Up to ' + amount(atomic, scope);
}

function Choice({
  name,
  checked,
  disabled,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onChange(): void;
  children: ReactNode;
}) {
  return (
    <label className="key-choice">
      <input
        type="radio"
        className="sr-only"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {children}
    </label>
  );
}

function LimitChoice({
  id,
  value,
  onChange,
  atomic,
  scope,
  disabled,
}: {
  id: string;
  value: string;
  onChange(value: string): void;
  atomic: string | null;
  scope: BuyerKeyScope;
  disabled: boolean;
}) {
  const [other, setOther] = useState('');
  return (
    <fieldset className="key-field">
      <legend>Spending limit, in {x402Asset(scope)}</legend>
      <div className="key-limits">
        {KEY_PRESETS.map((preset) => (
          <Choice
            key={preset.value}
            name={id + '-limit'}
            checked={value === preset.value && !other}
            disabled={disabled}
            onChange={() => {
              setOther('');
              onChange(preset.value);
            }}
          >
            {preset.label}
          </Choice>
        ))}
        <FormInput
          aria-label={'Other limit, in ' + x402Asset(scope)}
          aria-describedby={id + '-limit-help'}
          aria-invalid={atomic === null}
          placeholder="Other"
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          value={other}
          onChange={(event) => {
            const next = event.target.value.replace(',', '.');
            setOther(next);
            onChange(next);
          }}
        />
      </div>
      <p
        id={id + '-limit-help'}
        className={atomic === null ? 'preview-field-error' : 'ui-help-text'}
        aria-live="polite"
      >
        {atomic === null
          ? 'Enter an amount with up to 6 decimals.'
          : atomic === FREE_ONLY
            ? 'This key works with free models only.'
            : `The key stops at ${amount(atomic, scope)} in total. It never resets.`}
      </p>
    </fieldset>
  );
}

function ToolField({
  id,
  tool,
  disabled,
  onTool,
}: {
  id: string;
  tool: ToolChoice;
  disabled: boolean;
  onTool(tool: ToolChoice): void;
}) {
  return (
    <fieldset className="key-field">
      <legend>Where will you use it?</legend>
      <div className="key-tools">
        {TOOL_CHOICES.map((choice) => (
          <Choice
            key={choice}
            name={id + '-tool'}
            checked={tool === choice}
            disabled={disabled}
            onChange={() => onTool(choice)}
          >
            <span className="preview-tool-logo">
              <ServiceLogo service={toolNames[choice]} />
            </span>
            {toolNames[choice]}
          </Choice>
        ))}
      </div>
    </fieldset>
  );
}

export function KeyMaker({
  snapshot,
  initialTool,
  disabled,
  busy,
  create,
}: {
  snapshot: BuyerApiKeysSnapshot;
  initialTool?: ToolChoice;
  disabled: boolean;
  busy: boolean;
  create(name: string, limitAtomic: string, tool: ToolChoice): void;
}) {
  const id = useId();
  const { scope, keys } = snapshot;
  const [tool, setTool] = useState<ToolChoice>(
    initialTool ?? AGENT_TOOLS.CLAUDE_CODE,
  );
  const [typed, setTyped] = useState<string>();
  const [limit, setLimit] = useState<string>(
    usdcMint(scope.mint) ? USDC_API.DEFAULT_LIMIT : FREE_ONLY,
  );
  const name = typed ?? suggestedName(tool, keys);
  const atomic = keyLimit(limit, scope);
  const valid =
    atomic !== null && !!name.trim() && name.length <= BUYER_API_KEYS.MAX_NAME;
  return (
    <form
      className="key-maker"
      aria-label="Create API key"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !disabled && !busy) create(name.trim(), atomic, tool);
      }}
    >
      <div className="key-maker-fields">
        <ToolField id={id} tool={tool} disabled={disabled} onTool={setTool} />
        <FormField label="Name" htmlFor={id + '-name'}>
          <FormInput
            id={id + '-name'}
            value={name}
            maxLength={BUYER_API_KEYS.MAX_NAME}
            disabled={disabled}
            onChange={(event) => setTyped(event.target.value)}
          />
        </FormField>
        <LimitChoice
          id={id}
          value={limit}
          onChange={setLimit}
          atomic={atomic}
          scope={scope}
          disabled={disabled}
        />
      </div>
      <div className="key-maker-result">
        <KeyCard
          name={name}
          tool={tool}
          limit={limitText(atomic, scope)}
          value={BUYER_API_KEYS.TOKEN_PREFIX + '•'.repeat(HIDDEN_LENGTH)}
          created={false}
        />
        <Button
          type="submit"
          className="key-cta"
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={disabled || busy || !valid}
        >
          Create API key
        </Button>
      </div>
    </form>
  );
}
