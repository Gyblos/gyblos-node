import { useEffect, useState } from 'react';

import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
  WELCOME_STATUS as W,
  WELCOME_NODES,
  type Welcome,
} from '@gyblos/config/desktop-login';
import { modelFamily } from '@gyblos/protocol/model-family';

import { DESKTOP_LINK } from '../links/model';
import { BUTTON_VARIANT } from './constants';
import { DesktopLinkAnchor } from './DesktopLink';
import { FormActions } from './Form';
import { Gift } from './Icons';
import { Modal } from './Modal';
import { ModelMark } from './ModelMark';
import { MotionPresence } from './Motion';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';

export function BillingCredit() {
  const [credit, setCredit] = useState<Welcome>();
  const [wallet, setWallet] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [claimed, setClaimed] = useState(false);
  useEffect(() => {
    const login = window.desktopLogin;
    if (!login) return;
    const unsubscribe = login.subscribe((state) => {
      setPending(false);
      if (state.phase !== S.ACTIVE) {
        setCredit(undefined);
        return;
      }
      setWallet(state.useUsdc);
      if (state.welcome) setCredit(state.welcome);
      else login.send(A.CREDIT_STATUS);
    });
    login.send(A.CREDIT_STATUS);
    return unsubscribe;
  }, []);
  const unread = credit?.status === W.UNAVAILABLE;
  if (!credit || (unread && wallet === undefined && !claimed)) return null;
  return (
    <WelcomeCredit
      credit={credit}
      wallet={wallet === true}
      creditSelected={wallet === false}
      useWallet={() => {
        setPending(true);
        window.desktopLogin?.send(A.CREDIT_USDC);
      }}
      pending={pending}
      claim={() => {
        setPending(true);
        setClaimed(true);
        window.desktopLogin?.send(A.CREDIT_CLAIM);
      }}
    />
  );
}

function WalletDialog({
  close,
  useWallet,
}: {
  close(): void;
  useWallet(): void;
}) {
  return (
    <Modal title="Switch to USDC?" size="md" close={close}>
      <div className="ui-form">
        <p>
          Future paid requests will use USDC from your wallet at the seller’s
          price, within your spending limits.
        </p>
        <p className="ui-help-text">
          Your last request won’t be retried. Nothing will be charged now.
        </p>
        <FormActions>
          <Button onClick={close}>Cancel</Button>
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            onClick={() => {
              close();
              useWallet();
            }}
          >
            Use USDC
          </Button>
        </FormActions>
      </div>
    </Modal>
  );
}
interface CreditProps {
  credit: Welcome;
  claim(): void;
  pending?: boolean;
  initiallyOpen?: boolean;
  wallet: boolean;
  creditSelected?: boolean;
  useWallet(): void;
}
function canSwitch({ credit, creditSelected, wallet }: CreditProps) {
  return (
    creditSelected ||
    (wallet && credit.status === W.UNAVAILABLE) ||
    credit.status === W.GRANTED ||
    credit.status === W.EXPIRED
  );
}
export function WelcomeCredit(props: CreditProps) {
  const { credit, claim, wallet, useWallet, pending = false } = props;
  const [open, setOpen] = useState(props.initiallyOpen ?? false);
  const [confirm, setConfirm] = useState(false);
  const switchable = canSwitch(props);
  const close = () => setOpen(false);
  const { eligible, expiry, balance, unavailable } = presentation(credit);
  if (!eligible && !expiry && !unavailable) return null;
  const until = new Date(expiry);
  return (
    <section className="ui-section" aria-label="Welcome credit">
      <ul className="preview-method-list">
        <li className="preview-method-row">
          <span className="ui-icon-tile" aria-hidden="true">
            <Gift size={18} />
          </span>
          <div className="preview-method-copy">
            <span className="preview-method-name">
              <h3>{eligible ? '$5 welcome credit' : 'Welcome credit'}</h3>
              {!!expiry && (
                <Tag tone={TONE.SUCCESS} dot>
                  Active
                </Tag>
              )}
            </span>
            <span className="ui-help-text" aria-live="polite">
              {unavailable ??
                (expiry ? (
                  <>
                    {balance} left, expires{' '}
                    <time dateTime={until.toISOString()}>
                      {until.toLocaleString('en-US', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </time>
                  </>
                ) : (
                  'Valid for 30 days on selected Gyblos nodes only.'
                ))}
            </span>
          </div>
          <div className="preview-method-actions">
            {!unavailable && (
              <Button disabled={pending} onClick={() => setOpen(true)}>
                {expiry ? 'View nodes' : 'View offer'}
              </Button>
            )}
            {switchable &&
              (wallet ? (
                <Tag>Using USDC</Tag>
              ) : (
                <Button disabled={pending} onClick={() => setConfirm(true)}>
                  Switch to USDC…
                </Button>
              ))}
          </div>
        </li>
      </ul>
      <MotionPresence>
        {confirm && switchable && !wallet && (
          <WalletDialog close={() => setConfirm(false)} useWallet={useWallet} />
        )}
      </MotionPresence>
      <MotionPresence>
        {open && !unavailable && (
          <CreditDialog
            expiry={expiry}
            close={close}
            pending={pending}
            claim={claim}
          />
        )}
      </MotionPresence>
    </section>
  );
}

const MICROS_PER_CENT = 10000;
const CENTS_PER_DOLLAR = 100;
const NODE_FRAGMENT = 8;
function presentation(credit: Welcome) {
  const eligible = credit.status === W.ELIGIBLE;
  const active = credit.status === W.GRANTED;
  const welcome = active
    ? credit.expiresAt <= Date.now()
      ? W.EXPIRED
      : credit.valueUsdMicros
        ? 'active'
        : 'spent'
    : credit.status;
  const expiry = active && welcome === 'active' ? credit.expiresAt : 0;
  const balance = active
    ? '$' +
      (
        Math.floor(credit.valueUsdMicros / MICROS_PER_CENT) / CENTS_PER_DOLLAR
      ).toFixed(2)
    : '';
  const unavailable =
    welcome === W.YOUNG
      ? 'Your GitHub account must be at least 6 months old.'
      : welcome === W.FULL
        ? 'All 100 welcome credits have been claimed.'
        : welcome === W.EXPIRED
          ? 'Your 30-day credit has expired.'
          : welcome === 'spent'
            ? 'You used all of your welcome credit.'
            : welcome === W.OTHER
              ? 'Already claimed on another buyer node.'
              : welcome === W.UNAVAILABLE
                ? 'Your credit can’t be checked right now.'
                : null;

  return { eligible, expiry, balance, unavailable };
}
function CreditDialog({
  expiry,
  close,
  pending,
  claim,
}: {
  expiry: number;
  close(): void;
  pending: boolean;
  claim(): void;
}) {
  return (
    <Modal
      title={expiry ? 'Eligible nodes and models' : '$5 welcome credit'}
      size="md"
      close={close}
    >
      <div className="ui-form">
        {!expiry && (
          <p>
            Available to the first 100 people who claim it. Your GitHub account
            must be at least 6 months old.
          </p>
        )}
        <p>
          Share {expiry ? 'your credit' : '$5'} across the model and node pairs
          below for 30 days from claim. Other nodes are excluded, even if they
          offer the same model.
        </p>
        <div
          className="preview-settings-rows"
          role="list"
          aria-label="Included models"
        >
          {WELCOME_NODES.map(({ model, node }) => (
            <div role="listitem" key={model + node}>
              <span>
                <strong className="preview-marked-model">
                  <ModelMark family={modelFamily(model)} name={model} />
                  {model}
                </strong>
                <small>
                  <DesktopLinkAnchor
                    kind={DESKTOP_LINK.SELLER}
                    value={node}
                    label={model + ' seller in Gyblos Explorer'}
                  >
                    {node.slice(0, NODE_FRAGMENT)}…{node.slice(-NODE_FRAGMENT)}
                  </DesktopLinkAnchor>
                </small>
              </span>
            </div>
          ))}
        </div>
        <p className="ui-help-text">
          This one-time credit cannot be withdrawn. When it runs out or expires,
          your wallet won’t be charged automatically.
        </p>
        <FormActions>
          <Button onClick={close}>{expiry ? 'Done' : 'Cancel'}</Button>
          {!expiry && (
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              disabled={pending}
              onClick={() => {
                close();
                claim();
              }}
            >
              Claim
            </Button>
          )}
        </FormActions>
      </div>
    </Modal>
  );
}
