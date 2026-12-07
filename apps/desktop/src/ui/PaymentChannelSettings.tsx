import { CurrencyCircleDollar, Question } from '@phosphor-icons/react';
import { useState } from 'react';

import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { atomicToUsdc } from '@gyblos/node/node-config-price';

import { channelDepositAtomic, channelDepositError } from '../funding/model';
import { X402_ACTION } from '../x402-model';
import { AmountField } from './AmountField';
import { Section } from './Management';
import { Button, IconButton } from './UI';
import type { X402View } from './useX402';

export function PaymentChannelSettings({ buyer }: { buyer: X402View }) {
  const policy = buyer.state.policy;
  const configurable = !!policy?.depositAtomic && !buyer.state.summary.blocked;
  const automatic = policy?.automaticChannels !== false;
  const saved =
    policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const [draft, setDraft] = useState<{ saved: string; value: string }>();
  const value =
    draft?.saved === saved ? draft.value : atomicToUsdc(BigInt(saved));
  const [failure, setFailure] = useState('');
  const error = channelDepositError(value);
  const disabled = !configurable || buyer.busy;
  async function save(next: { automatic: boolean; depositAtomic: string }) {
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
  function saveDeposit() {
    const atomic = channelDepositAtomic(value);
    if (error || atomic === null || String(atomic) === saved) return;
    void save({ automatic, depositAtomic: String(atomic) });
  }
  return (
    <Section
      title="Payment channels"
      icon={<CurrencyCircleDollar size={16} weight="bold" />}
    >
      <div className="preview-settings-rows">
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
              A paid request opens a channel by itself when the deposit is
              covered.
            </small>
          </span>
          <Button
            className="pk-switch"
            role="switch"
            aria-checked={automatic}
            aria-label="Open payment channels automatically"
            disabled={disabled}
            onClick={() =>
              void save({ automatic: !automatic, depositAtomic: saved })
            }
          >
            <span className="pk-switch-thumb" aria-hidden="true" />
          </Button>
        </div>
        <div>
          <span>
            Deposit per channel
            <small id="channel-deposit-help" className="ui-help-text">
              {automatic
                ? 'Each new channel opens with this deposit.'
                : 'Applies when channels are on.'}
            </small>
          </span>
          <div className="preview-setting-control">
            <div
              className="preview-deposit-field"
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget))
                  saveDeposit();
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
                  error || failure
                    ? 'channel-deposit-error'
                    : 'channel-deposit-help'
                }
                disabled={disabled || !automatic}
                onEnter={saveDeposit}
              />
              {(error || failure) && (
                <p
                  id="channel-deposit-error"
                  className="preview-field-error"
                  role="alert"
                >
                  {error || failure}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </Section>
  );
}
