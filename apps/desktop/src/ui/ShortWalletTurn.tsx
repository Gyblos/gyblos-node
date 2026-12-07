import { Check, Copy } from '@phosphor-icons/react';
import { useState } from 'react';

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

const SHORT_WALLET = 'Not enough USDC to open a channel. Your draft is kept.';

function LockedWalletTurn() {
  const { busy, activate } = useDesktopWalletActions();
  return (
    <>
      <Notice tone={TONE.WARNING}>
        Your wallet is locked. Unlock it to copy the address and open a channel.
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
}

function CopyAddressButton({ payer }: { payer: string }) {
  const [copied, setCopied] = useState<boolean>();
  async function copy() {
    setCopied(undefined);
    setCopied(
      (await window.desktopFunding?.copyAddress(payer).catch(() => false)) ??
        false,
    );
  }
  return (
    <>
      <Button variant={BUTTON_VARIANT.SECONDARY} onClick={() => void copy()}>
        {copied ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <Copy size={14} aria-hidden="true" />
        )}
        {copied ? 'Copied' : 'Copy wallet address'}
      </Button>
      <span className="sr-only" role="status">
        {copied === undefined
          ? ''
          : copied
            ? 'Address copied.'
            : 'Could not copy.'}
      </span>
    </>
  );
}

export function ShortWalletTurn({
  buyer,
  onSendAgain,
}: {
  buyer?: X402View;
  onSendAgain?: () => void;
}) {
  const policy = buyer?.state.policy;
  const wallet = useDesktopWallet();
  const observation = useBuyerFunding(policy?.payer, undefined, !!policy);
  const { loading } = observation;
  const [kept, setKept] = useState(observation.funding);
  if (observation.funding && observation.funding !== kept)
    setKept(observation.funding);
  const funding = observation.funding ?? (loading ? kept : null);
  if (!policy) return <Notice tone={TONE.DANGER}>{SHORT_WALLET}</Notice>;
  if (!fundingAllowed(wallet, policy.payer)) return <LockedWalletTurn />;
  const required =
    policy.depositAtomic ?? BUYER_SESSION_DEFAULT_POLICY.depositAtomic;
  const balance = funding?.balanceAtomic ?? null;
  const enough = balance !== null && BigInt(balance) >= BigInt(required);
  return (
    <>
      <Notice tone={enough ? TONE.SUCCESS : TONE.DANGER}>
        {balance === null || !funding
          ? SHORT_WALLET
          : enough
            ? shortWalletRefreshed(balance, funding.network)
            : shortWalletNotice(required, balance, funding.network)}
      </Notice>
      <div className="answer-actions">
        {!enough && <CopyAddressButton payer={policy.payer} />}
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
