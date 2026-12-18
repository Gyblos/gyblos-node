import { useState } from 'react';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { channelCountText } from '../channel-settings';
import { X402_ACTION } from '../x402-model';
import { AmountField } from './AmountField';
import type { X402View } from './useX402';

const COPY = {
  label: 'Most channels open at once',
  help:
    'One channel per seller, from 1 to ' +
    BATCH_SESSION_DEFAULTS.maxSessions +
    '. At this number, a new seller waits until a channel returns its deposit.',
  invalid:
    'Enter a whole number from 1 to ' +
    BATCH_SESSION_DEFAULTS.maxSessions +
    '.',
  failed: 'Could not save the payment channel setting.',
} as const;
const parse = (value: string) => {
  const count = channelCountText(value);
  return count === null ? null : BigInt(count);
};

export function MaxChannelsSetting({ buyer }: { buyer: X402View }) {
  const policy = buyer.state.policy;
  const saved = buyer.state.channels?.maxChannels;
  const [draft, setDraft] = useState<{ saved: number; value: string }>();
  const [failure, setFailure] = useState('');
  if (saved === undefined) return null;
  const value = draft?.saved === saved ? draft.value : String(saved);
  const count = channelCountText(value);
  const message = count === null ? COPY.invalid : failure;
  const disabled = !policy || buyer.state.summary.blocked || buyer.busy;
  async function commit() {
    if (!policy || disabled || count === null || count === saved) return;
    setFailure('');
    const result = await buyer.run({
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: policy.policyId,
      setting: { maxChannels: count },
    });
    if (result?.error || result?.channels?.maxChannels !== count)
      setFailure(result?.error ?? COPY.failed);
  }
  return (
    <div>
      <span>
        {COPY.label}
        <small
          id="max-channels-help"
          className={message ? 'preview-field-error' : 'ui-help-text'}
          role={message ? 'alert' : undefined}
        >
          {message || COPY.help}
        </small>
      </span>
      <div
        className="preview-setting-control"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) void commit();
        }}
      >
        <AmountField
          id="max-channels"
          compact
          unit="channels"
          value={value}
          onChange={(next) => setDraft({ saved, value: next })}
          parse={parse}
          format={String}
          step={1n}
          invalid={count === null}
          describedBy="max-channels-help"
          disabled={disabled}
          onEnter={() => void commit()}
        />
      </div>
    </div>
  );
}
