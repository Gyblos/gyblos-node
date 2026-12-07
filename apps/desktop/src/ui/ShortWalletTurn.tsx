import { Check, Copy } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';

import { shortWalletNotice, shortWalletRefreshed } from '../funding/model';
import { fundingAllowed } from '../wallet/model';
import { BUTTON_VARIANT } from './constants';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Button } from './UI';
import { useBuyerFunding } from './useBuyerFunding';
import type { X402View } from './useX402';
import { useDesktopWallet, useDesktopWalletActions } from './WalletState';

export function ShortWalletTurn({
  buyer,
  onSendAgain,
}: {
  buyer?: X402View;
  onSendAgain?: () => void;
}) {
  const policy = buyer?.state.policy;
  const wallet = useDesktopWallet();
  const { busy, activate } = useDesktopWalletActions();
  const observation = useBuyerFunding(policy?.payer, undefined, !!policy);
  const { funding, loading } = observation;
  const [copied, setCopied] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1000);
    return () => clearTimeout(timer);
  }, [copied]);
  const required =
    policy?.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  if (!policy || !fundingAllowed(wallet, policy.payer))
    return (
      <>
        <Notice tone={TONE.WARNING}>
          Your wallet is locked. Unlock it to copy the address and open a
          channel.
        </Notice>
        <div className="answer-actions">
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={busy}
            onClick={() => void activate()}
          >
            {busy ? 'Waiting for device approval…' : 'Unlock wallet'}
          </Button>
        </div>
      </>
    );
  const payer = policy.payer;
  const balance = funding?.balanceAtomic ?? null;
  const enough = balance !== null && BigInt(balance) >= BigInt(required);
  async function copyAddress() {
    const ok = await window.desktopFunding
      ?.copyAddress(payer)
      .catch(() => false);
    setCopied(!!ok);
    setAnnouncement(ok ? 'Address copied.' : 'Could not copy.');
  }
  return (
    <>
      <Notice tone={enough ? TONE.SUCCESS : TONE.DANGER}>
        {balance === null || !funding
          ? 'Not enough USDC to open a channel. Your draft is kept.'
          : enough
            ? shortWalletRefreshed(balance, funding.network)
            : shortWalletNotice(required, balance, funding.network)}
      </Notice>
      <span className="sr-only" role="status">
        {announcement}
      </span>
      <div className="answer-actions">
        {!enough && (
          <Button
            variant={BUTTON_VARIANT.SECONDARY}
            onClick={() => void copyAddress()}
          >
            {copied ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <Copy size={14} aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy wallet address'}
          </Button>
        )}
        <Button
          variant={BUTTON_VARIANT.SECONDARY}
          disabled={loading}
          onClick={observation.refresh}
        >
          {loading && <span className="ui-inline-spinner" aria-hidden="true" />}
          {loading ? 'Checking balance…' : 'Refresh balance'}
        </Button>
        {enough && onSendAgain && (
          <Button variant={BUTTON_VARIANT.PRIMARY} onClick={onSendAgain}>
            Send again
          </Button>
        )}
      </div>
    </>
  );
}
