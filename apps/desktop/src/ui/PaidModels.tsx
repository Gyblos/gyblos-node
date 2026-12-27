import { useState } from 'react';

import { atomicToUsdc } from '@gyblos/node/node-config-price';

import type { DesktopChannelList } from '../channels-model';
import { paidChatSessionOpen } from '../x402-model';
import { X402_ACTION } from '../x402/constants';
import { AmountField } from './AmountField';
import { channelHoldings } from './channel-rows';
import { BUTTON_VARIANT, PAID_MODELS_STATUS } from './constants';
import { Notice } from './Notice';
import {
  paidDraftFromPolicy,
  paidModelsEditable,
  paidModelsStatus,
  paidSaveInput,
  paidTagText,
  parsePaidMaximum,
  parsePaidPrice,
  samePaidDraft,
  type PaidDraft,
  type PaidModelsStatus,
  type PaidPolicy,
} from './paid-models';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button, InlineSpinner } from './UI';
import type { X402View } from './useX402';

const SAVE_ERROR =
  'Enter a positive maximum per response and at least one positive price, with up to six decimal places.';
const CHAT_AND_TOOLS_HELP =
  'In chat and in your tools, such as OpenCode. Off: everything uses free models.';
const SWITCH_HELP = {
  [PAID_MODELS_STATUS.EXTERNAL]:
    'This buyer was connected from outside the app. Change it in its own settings.',
  [PAID_MODELS_STATUS.UNAVAILABLE]: 'Start the buyer to change paid models.',
  [PAID_MODELS_STATUS.NO_DISCOVERY]:
    'Paid models need open seller discovery. Until then, everything uses free models.',
  [PAID_MODELS_STATUS.SESSION]: CHAT_AND_TOOLS_HELP,
  [PAID_MODELS_STATUS.EDITABLE]: CHAT_AND_TOOLS_HELP,
} as const;

export function PaidModels({
  buyer,
  channels,
  notify,
}: {
  buyer?: X402View;
  channels: DesktopChannelList | null;
  notify(message: string): void;
}) {
  const policy = buyer?.state.policy ?? null;
  const sessionOpen = !!buyer && paidChatSessionOpen(buyer.state.summary);
  const status = paidModelsStatus({
    policy,
    managed: !!buyer?.state.managed,
    sessionOpen,
  });
  const editor = usePaidModelsEditor({ buyer, notify, policy, status });
  const { saved, draft } = editor;
  const tag = paidTagText(
    status,
    saved.enabled,
    channels && channelHoldings(channels.channels).count,
  );
  return (
    <section className="ui-section" aria-label="Paid models">
      <div className="ui-section-title">
        <h2>Paid models</h2>
        {tag && (
          <Tag
            tone={
              saved.enabled && status !== PAID_MODELS_STATUS.EXTERNAL
                ? TONE.SUCCESS
                : TONE.NEUTRAL
            }
            dot
          >
            {tag}
          </Tag>
        )}
      </div>
      <div className="preview-settings-rows">
        <PaidSwitchRow
          status={status}
          enabled={draft.enabled}
          disabled={!editor.editable}
          onToggle={() => editor.change({ ...draft, enabled: !draft.enabled })}
        />
        {draft.enabled && (
          <PaidTerms
            draft={draft}
            disabled={!editor.editable}
            onChange={editor.change}
            onEnter={() => void editor.save()}
          />
        )}
        {sessionOpen && <PaidSessionRow buyer={buyer} />}
        {(editor.dirty || editor.saving) && (
          <PaidSaveRow
            saving={editor.saving}
            canSave={editor.editable && !editor.invalid}
            onCancel={editor.cancel}
            onSave={() => void editor.save()}
          />
        )}
      </div>
      {editor.error && (
        <p role="alert" className="preview-field-error">
          {editor.error}
        </p>
      )}
      {status === PAID_MODELS_STATUS.EDITABLE && !saved.enabled && (
        <Notice>
          Your API keys only reach free sellers until paid models are on.
        </Notice>
      )}
    </section>
  );
}
function usePaidModelsEditor({
  buyer,
  notify,
  policy,
  status,
}: {
  buyer?: X402View;
  notify(message: string): void;
  policy: PaidPolicy | null;
  status: PaidModelsStatus;
}) {
  const saved = paidDraftFromPolicy(policy);
  const [edit, setEdit] = useState<PaidDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draft = edit ?? saved;
  const input = paidSaveInput(policy, draft);
  const invalid = draft.enabled && input === null;
  const dirty = edit !== null && !samePaidDraft(edit, saved);
  const editable = paidModelsEditable({
    status,
    busy: !!buyer?.busy,
    blocked: !!buyer?.state.summary.blocked,
    saving,
  });
  async function save() {
    if (invalid) {
      setError(SAVE_ERROR);
      return;
    }
    if (!buyer || !dirty || !input || !editable) return;
    setError('');
    setSaving(true);
    try {
      const result = await buyer.run(input);
      if (result?.error) setError(result.error);
      else if (result?.policy) {
        setEdit(null);
        notify(
          draft.enabled
            ? 'Paid models on for chat and API keys'
            : 'Back to free models only',
        );
      } else setError('Could not save paid models.');
    } finally {
      setSaving(false);
    }
  }
  return {
    saved,
    draft,
    dirty,
    invalid,
    saving,
    error,
    editable,
    change: setEdit,
    cancel() {
      setEdit(null);
      setError('');
    },
    save,
  };
}
function PaidSwitchRow({
  status,
  enabled,
  disabled,
  onToggle,
}: {
  status: PaidModelsStatus;
  enabled: boolean;
  disabled: boolean;
  onToggle(): void;
}) {
  return (
    <div>
      <span>
        Use paid models
        <small className="ui-help-text">{SWITCH_HELP[status]}</small>
      </span>
      <Button
        className="pk-switch"
        role="switch"
        aria-checked={enabled}
        aria-label="Use paid models"
        disabled={disabled}
        onClick={onToggle}
      >
        <span className="pk-switch-thumb" aria-hidden="true" />
      </Button>
    </div>
  );
}
function PaidTerms({
  draft,
  disabled,
  onChange,
  onEnter,
}: {
  draft: PaidDraft;
  disabled: boolean;
  onChange(next: PaidDraft): void;
  onEnter(): void;
}) {
  return (
    <>
      <PaidAmount
        id="paid-per-answer"
        label="Most per answer"
        help="One answer never costs more than this."
        value={draft.perAnswer}
        parse={parsePaidMaximum}
        disabled={disabled}
        onChange={(perAnswer) => onChange({ ...draft, perAnswer })}
        onEnter={onEnter}
      />
      <PaidAmount
        id="paid-input"
        label="Highest input price"
        help="Per 1M tokens you send. Pricier sellers are skipped."
        value={draft.input}
        parse={parsePaidPrice}
        disabled={disabled}
        onChange={(input) => onChange({ ...draft, input })}
        onEnter={onEnter}
      />
      <PaidAmount
        id="paid-output"
        label="Highest output price"
        help="Per 1M tokens you receive. Pricier sellers are skipped."
        value={draft.output}
        parse={parsePaidPrice}
        disabled={disabled}
        onChange={(output) => onChange({ ...draft, output })}
        onEnter={onEnter}
      />
      <div>
        <span>
          Sellers are chosen automatically
          <small className="ui-help-text">
            Chat and API keys use Auto: Gyblos picks a verified seller within
            these prices and tries another if one fails. In chat you can still
            pick a seller from the model menu.
          </small>
        </span>
        <Tag tone={TONE.INFO}>Auto</Tag>
      </div>
    </>
  );
}
function PaidSessionRow({ buyer }: { buyer?: X402View }) {
  return (
    <div>
      <span>
        A paid chat session is open
        <small className="ui-help-text">
          Finish it to change paid models. What you did not use stays in your
          wallet.
        </small>
      </span>
      <Button
        disabled={!buyer || buyer.busy || buyer.state.summary.blocked}
        onClick={() => {
          void buyer?.run({ action: X402_ACTION.FINISH });
        }}
      >
        Finish session
      </Button>
    </div>
  );
}
function PaidSaveRow({
  saving,
  canSave,
  onCancel,
  onSave,
}: {
  saving: boolean;
  canSave: boolean;
  onCancel(): void;
  onSave(): void;
}) {
  return (
    <div>
      <span>
        {saving ? (
          <span className="preview-label-tip">
            <InlineSpinner /> Saving…
          </span>
        ) : (
          'Unsaved changes'
        )}
        <small className="ui-help-text">
          Saving restarts the buyer for a few seconds.
        </small>
      </span>
      <span className="ui-section-actions">
        <Button disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={!canSave}
          onClick={onSave}
        >
          Save
        </Button>
      </span>
    </div>
  );
}
function PaidAmount({
  id,
  label,
  help,
  value,
  parse,
  disabled,
  onChange,
  onEnter,
}: {
  id: string;
  label: string;
  help: string;
  value: string;
  parse(value: string): bigint | null;
  disabled: boolean;
  onChange(value: string): void;
  onEnter(): void;
}) {
  const wrong = parse(value.trim()) === null;
  return (
    <div className="preview-setting-row">
      <label htmlFor={id} className="preview-setting-copy">
        {label}
        <small
          id={id + '-help'}
          className={wrong ? 'preview-field-error' : 'ui-help-text'}
        >
          {wrong ? 'Enter an amount with up to 6 decimals.' : help}
        </small>
      </label>
      <div className="preview-setting-control">
        <AmountField
          compact
          id={id}
          value={value}
          onChange={onChange}
          unit="USDC"
          placeholder="0"
          parse={parse}
          format={atomicToUsdc}
          step={10000n}
          invalid={wrong}
          describedBy={id + '-help'}
          disabled={disabled}
          onEnter={onEnter}
        />
      </div>
    </div>
  );
}
