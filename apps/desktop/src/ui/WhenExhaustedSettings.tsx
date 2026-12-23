import { ArrowsClockwise, Prohibit, Question } from '@phosphor-icons/react';
import { useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import type { WhenExhaustedSetting } from '../channel-settings';
import { channelDepositAtomic } from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { AmountField } from './AmountField';
import { MaxChannelsSetting } from './MaxChannelsSetting';
import { ChoiceCard, IconButton } from './UI';
import type { X402View } from './useX402';
import {
  continueLimitAtomic,
  continueLimitDraft,
  continueLimitError,
  WHEN_EXHAUSTED_OPTIONS,
} from './when-exhausted';

const ICONS = {
  [CHANNEL_WHEN_EXHAUSTED.CONTINUE]: ArrowsClockwise,
  [CHANNEL_WHEN_EXHAUSTED.ASK]: Question,
  [CHANNEL_WHEN_EXHAUSTED.STOP]: Prohibit,
} as const;
const LABEL = 'When a channel runs out';

function useWhenExhausted(buyer: X402View) {
  const policy = buyer.state.policy;
  const channels = buyer.state.channels;
  const [failure, setFailure] = useState('');
  const depositAtomic =
    policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const budgetAtomic =
    channels?.continueBudgetAtomic ??
    BUYER_SESSION_DEFAULT_POLICY.renewalBudgetAtomic;
  const disabled = !policy || buyer.state.summary.blocked || buyer.busy;
  async function save(setting: WhenExhaustedSetting) {
    if (!policy || disabled) return;
    setFailure('');
    const result = await buyer.run({
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: policy.policyId,
      setting,
    });
    const saved = result?.channels;
    if (
      !saved ||
      result.error ||
      saved.whenExhausted !== setting.mode ||
      (setting.mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE &&
        saved.continueBudgetAtomic !== setting.budgetAtomic)
    )
      setFailure(
        result?.error ?? 'Could not save the payment channel setting.',
      );
  }
  return { channels, depositAtomic, budgetAtomic, disabled, failure, save };
}

function ContinueLimitRow({
  setting,
}: {
  setting: ReturnType<typeof useWhenExhausted>;
}) {
  const saved = setting.budgetAtomic;
  const [draft, setDraft] = useState<{ saved: string; value: string }>();
  const value =
    draft?.saved === saved ? draft.value : continueLimitDraft(saved);
  const error = continueLimitError(value, setting.depositAtomic);
  const message = error || setting.failure;
  function commit() {
    const atomic = continueLimitAtomic(value);
    if (error || atomic === null || String(atomic) === saved) return;
    void setting.save({
      mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      budgetAtomic: String(atomic),
    });
  }
  return (
    <div>
      <span>
        Continue limit
        <small id="continue-limit-help" className="ui-help-text">
          Most USDC held in all open channels at once. Your wallet balance is
          also a limit.
        </small>
      </span>
      <div className="preview-setting-control">
        <div
          className="preview-deposit-field"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) commit();
          }}
        >
          <AmountField
            id="continue-limit"
            compact
            unit="USDC"
            value={value}
            onChange={(next) => setDraft({ saved, value: next })}
            parse={channelDepositAtomic}
            format={atomicToUsdc}
            step={BigInt(setting.depositAtomic)}
            placeholder="No limit"
            invalid={!!error}
            describedBy={
              message ? 'continue-limit-error' : 'continue-limit-help'
            }
            disabled={setting.disabled}
            onEnter={commit}
          />
          {message && (
            <p
              id="continue-limit-error"
              className="preview-field-error"
              role="alert"
            >
              {message}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

export function WhenExhaustedSettings({ buyer }: { buyer: X402View }) {
  const setting = useWhenExhausted(buyer);
  const mode = setting.channels?.whenExhausted;
  if (!mode) return null;
  function choose(next: (typeof WHEN_EXHAUSTED_OPTIONS)[number]['value']) {
    if (next === mode) return;
    void setting.save(
      next === CHANNEL_WHEN_EXHAUSTED.CONTINUE
        ? { mode: next, budgetAtomic: setting.budgetAtomic }
        : { mode: next },
    );
  }
  return (
    <>
      <div className="preview-choice-row">
        <span>
          <span className="preview-label-tip">
            {LABEL}
            <IconButton
              className="preview-info-tip"
              label="About when a channel runs out"
              title="Continue opens a new channel with the same seller within the continue limit. Ask me asks before replacing a channel. Stop opens no new channels."
            >
              <Question size={14} />
            </IconButton>
          </span>
          <small className="ui-help-text">
            Choose what happens when a seller&apos;s channel can&apos;t cover
            the next reply.
          </small>
        </span>
        <fieldset
          className="ui-choice-grid preview-choice-stack"
          role="radiogroup"
          aria-label={LABEL}
          disabled={setting.disabled}
        >
          {WHEN_EXHAUSTED_OPTIONS.map(({ value, title, description }) => {
            const Glyph = ICONS[value];
            return (
              <ChoiceCard
                key={value}
                name="when-exhausted"
                title={title}
                description={description}
                leading={<Glyph size={24} aria-hidden="true" />}
                selected={value === mode}
                onSelect={() => choose(value)}
              />
            );
          })}
        </fieldset>
        {setting.failure && mode !== CHANNEL_WHEN_EXHAUSTED.CONTINUE && (
          <p className="preview-field-error" role="alert">
            {setting.failure}
          </p>
        )}
      </div>
      {mode === CHANNEL_WHEN_EXHAUSTED.CONTINUE && (
        <ContinueLimitRow setting={setting} />
      )}
      <MaxChannelsSetting buyer={buyer} />
    </>
  );
}
