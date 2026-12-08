import { CurrencyCircleDollar, Question } from '@phosphor-icons/react';
import { useState } from 'react';

import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { channelDepositAtomic, channelDepositError } from '../funding/model';
import { X402_ACTION } from '../x402-model';
import type { ChannelTerms } from '../x402-startup';
import { AmountField } from './AmountField';
import { Section } from './Management';
import { Button, IconButton } from './UI';
import type { X402View } from './useX402';
import { WhenExhaustedSettings } from './WhenExhaustedSettings';

function useChannelTerms(buyer: X402View) {
  const policy = buyer.state.policy;
  const [failure, setFailure] = useState('');
  const automatic = policy?.automaticChannels !== false;
  const depositAtomic =
    policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const disabled =
    !policy?.depositAtomic || buyer.state.summary.blocked || buyer.busy;
  async function save(next: ChannelTerms) {
    if (!policy || disabled) return;
    setFailure('');
    const result = await buyer.run({
      action: X402_ACTION.CONFIGURE_CHANNELS,
      policyId: policy.policyId,
      ...next,
    });
    if (
      !result?.policy ||
      result.error ||
      result.policy.depositAtomic !== next.depositAtomic ||
      (result.policy.automaticChannels !== false) !== next.automatic
    )
      setFailure(
        result?.error ?? 'Could not save the payment channel settings.',
      );
  }
  return { automatic, depositAtomic, disabled, failure, save };
}

function AutomaticChannelsRow({
  terms,
}: {
  terms: ReturnType<typeof useChannelTerms>;
}) {
  return (
    <div>
      <span>
        <span className="preview-label-tip">
          Open payment channels automatically
          <IconButton
            className="preview-info-tip"
            label="About automatic channels"
            title="Off, a paid request stops and asks before opening a channel."
          >
            <Question size={14} />
          </IconButton>
        </span>
        <small className="ui-help-text">
          A paid request opens a channel by itself when the deposit is covered.
        </small>
      </span>
      <Button
        className="pk-switch"
        role="switch"
        aria-checked={terms.automatic}
        aria-label="Open payment channels automatically"
        disabled={terms.disabled}
        onClick={() =>
          void terms.save({
            automatic: !terms.automatic,
            depositAtomic: terms.depositAtomic,
          })
        }
      >
        <span className="pk-switch-thumb" aria-hidden="true" />
      </Button>
    </div>
  );
}

function ChannelDepositRow({
  terms,
}: {
  terms: ReturnType<typeof useChannelTerms>;
}) {
  const saved = terms.depositAtomic;
  const [draft, setDraft] = useState<{ saved: string; value: string }>();
  const value =
    draft?.saved === saved ? draft.value : atomicToUsdc(BigInt(saved));
  const error = channelDepositError(value);
  const message = error || terms.failure;
  function commit() {
    const atomic = channelDepositAtomic(value);
    if (error || atomic === null || String(atomic) === saved) return;
    void terms.save({
      automatic: terms.automatic,
      depositAtomic: String(atomic),
    });
  }
  return (
    <div>
      <span>
        Deposit per channel
        <small id="channel-deposit-help" className="ui-help-text">
          {terms.automatic
            ? 'Each new channel opens with this deposit.'
            : 'Applies when channels are on.'}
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
            id="channel-deposit"
            compact
            unit="USDC"
            value={value}
            onChange={(next) => setDraft({ saved, value: next })}
            parse={channelDepositAtomic}
            format={atomicToUsdc}
            step={BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic)}
            invalid={!!error}
            describedBy={
              message ? 'channel-deposit-error' : 'channel-deposit-help'
            }
            disabled={terms.disabled || !terms.automatic}
            onEnter={commit}
          />
          {message && (
            <p
              id="channel-deposit-error"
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

export function PaymentChannelSettings({ buyer }: { buyer: X402View }) {
  const terms = useChannelTerms(buyer);
  return (
    <Section
      title="Payment channels"
      icon={<CurrencyCircleDollar size={16} weight="bold" />}
    >
      <div className="preview-settings-rows">
        <AutomaticChannelsRow terms={terms} />
        <ChannelDepositRow terms={terms} />
        <WhenExhaustedSettings buyer={buyer} />
      </div>
    </Section>
  );
}
