import { Check, Copy, EyeSlash, Key } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';

import { WALLET_PRIVATE_KEY, WALLET_STATUS } from '../wallet/model';
import { BUTTON_VARIANT, PRIVATE_KEY } from './constants';
import { FormActions, FormInput, InfoTip } from './Form';
import { HoldButton } from './HoldButton';
import { Section } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import { releaseSecretClipboard } from './secret-clipboard-client';
import { TONE } from './status-tone';
import { Button } from './UI';
import { useDesktopWallet, useDesktopWalletActions } from './WalletState';

function RevealedKey({
  secret,
  copied,
  copyFailed,
  hide,
  copy,
}: {
  secret: string;
  copied: boolean;
  copyFailed: boolean;
  hide(): void;
  copy(): void;
}) {
  return (
    <div className="ui-field">
      <label htmlFor="wallet-private-key">Private key</label>
      <div className="ui-copy-field ui-copy-field--reveal">
        <FormInput
          id="wallet-private-key"
          readOnly
          value={secret}
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          variant={BUTTON_VARIANT.GHOST}
          aria-label="Hide private key"
          onKeyDown={(event) => {
            if (event.repeat) event.preventDefault();
          }}
          onClick={hide}
        >
          <EyeSlash size={16} />
        </Button>
        <Button
          variant={BUTTON_VARIANT.GHOST}
          aria-label="Copy private key"
          onClick={copy}
        >
          {copied ? <Check size={16} /> : <Copy size={16} />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <small className="ui-help-text">
        In Phantom or Solflare, choose Import private key and paste it.
      </small>
      {copyFailed && <p role="alert">The key could not be copied.</p>}
    </div>
  );
}

export function PrivateKeyReveal({ focus = false }: { focus?: boolean }) {
  const [secret, setSecret] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const generation = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const moved = useRef(focus);
  useEffect(
    () => () => {
      generation.current++;
      void releaseSecretClipboard();
    },
    [],
  );
  useEffect(() => {
    if (moved.current) root.current?.querySelector('button')?.focus();
  }, [secret]);
  const reveal = async () => {
    const current = ++generation.current;
    setFailed(false);
    const reply = await window.desktopWallet?.privateKey().catch(() => null);
    if (current !== generation.current) return;
    if (reply?.status === WALLET_PRIVATE_KEY.STATUS.CANCELLED) return;
    moved.current = true;
    if (reply?.status === WALLET_PRIVATE_KEY.STATUS.SHOWN) setSecret(reply.key);
    else setFailed(true);
  };
  const hide = () => {
    generation.current++;
    moved.current = true;
    void releaseSecretClipboard();
    setSecret(undefined);
    setCopied(false);
    setCopyFailed(false);
  };
  const copy = async () => {
    if (!secret) return;
    const current = generation.current;
    const done = await window.desktopWallet
      ?.copyPrivateKey(secret)
      .catch(() => false);
    if (current !== generation.current) return;
    setCopied(done === true);
    setCopyFailed(done !== true);
    if (done)
      setTimeout(() => {
        if (current === generation.current) setCopied(false);
      }, PRIVATE_KEY.COPIED_MS);
  };
  return (
    <div className="ui-private-key" ref={root}>
      <Notice tone={TONE.DANGER}>{WALLET_PRIVATE_KEY.WARNING}</Notice>
      {secret ? (
        <RevealedKey
          secret={secret}
          copied={copied}
          copyFailed={copyFailed}
          hide={hide}
          copy={() => void copy()}
        />
      ) : (
        <>
          <HoldButton
            label="Hold to show key"
            holdMs={PRIVATE_KEY.HOLD_MS}
            onComplete={() => void reveal()}
          />
          {failed && <p role="alert">The key could not be shown. Try again.</p>}
        </>
      )}
    </div>
  );
}

function PrivateKeyDialog({ close }: { close(): void }) {
  return (
    <Modal title="Private key" size="sm" close={close}>
      <PrivateKeyReveal />
      <FormActions>
        <Button onClick={close}>Done</Button>
      </FormActions>
    </Modal>
  );
}

export function WalletKeySection() {
  const wallet = useDesktopWallet();
  const { busy, activate } = useDesktopWalletActions();
  const [open, setOpen] = useState(false);
  const ready = wallet.status === WALLET_STATUS.READY;
  const locked = wallet.status === WALLET_STATUS.LOCKED;
  useEffect(() => {
    if (!ready) setOpen(false);
  }, [ready]);
  return (
    <Section title="Wallet" icon={<Key size={16} weight="bold" />}>
      <div className="preview-settings-rows">
        <div>
          <span>
            <span className="preview-label-tip">
              Private key
              <InfoTip
                label="the private key"
                tip="The key of this wallet in the format Phantom and Solflare import. Whoever has it controls the wallet's funds."
              />
            </span>
            <small className="ui-help-text">
              {ready
                ? 'Open this wallet in Phantom or Solflare.'
                : locked
                  ? 'Unlock the wallet to show its key.'
                  : 'Available when your wallet is ready.'}
            </small>
          </span>
          {locked ? (
            <Button disabled={busy} onClick={() => void activate()}>
              Unlock wallet
            </Button>
          ) : (
            <Button disabled={!ready} onClick={() => setOpen(true)}>
              Show private key
            </Button>
          )}
        </div>
      </div>
      <MotionPresence>
        {open && ready && <PrivateKeyDialog close={() => setOpen(false)} />}
      </MotionPresence>
    </Section>
  );
}

export function OptionalPrivateKey() {
  const [open, setOpen] = useState(false);
  if (open) return <PrivateKeyReveal focus />;
  return (
    <div className="wallet-onboarding-actions">
      <span className="preview-label-tip">
        <Button onClick={() => setOpen(true)}>Show private key</Button>
        <InfoTip
          label="showing the private key"
          tip="Optional. Only to open this wallet in Phantom or Solflare."
        />
      </span>
    </div>
  );
}
