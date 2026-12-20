import { GithubLogo, LockSimple } from '@phosphor-icons/react';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';

import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { BUYER_AUTH_LIMITS } from '@gyblos/protocol/buyer-auth';

import type {} from '../login-model';

import { prefersLightTheme, themeStyle } from '../theme';
import { COPY_VARIANT, BUTTON_VARIANT as V } from './constants';
import { CopyButton } from './CopyButton';
import { FormActions, ValueField } from './Form';
import { FundsRecovery } from './FundsRecovery';
import { Section } from './Management';
import { Modal } from './Modal';
import { Notice } from './Notice';
import { TONE } from './status-tone';
import { Tag } from './Tag';
import { Button } from './UI';
import { DesktopWalletProvider } from './WalletState';

const Account = createContext('');
function send(action: LoginAction) {
  window.desktopLogin?.send(action);
}
function cancel() {
  send(A.CANCEL);
}
function DeviceDialog({ state }: { state: LoginState }) {
  if (state.phase === S.CODE)
    return (
      <Modal title="Sign in with GitHub" close={cancel} size="sm">
        <div className="ui-section">
          <Tag tone={TONE.INFO} dot>
            Waiting for approval
          </Tag>
          <p>
            Enter this code at{' '}
            <strong>{BUYER_AUTH_LIMITS.verificationUri}</strong> in your
            browser. Return here after approval.
          </p>
          <ValueField label="Device code" value={state.code}>
            <CopyButton
              label="Copy device code"
              value={state.code}
              variant={COPY_VARIANT.TEXT}
            />
          </ValueField>
          <FormActions>
            <Button onClick={cancel}>Cancel</Button>
          </FormActions>
        </div>
      </Modal>
    );
  if (state.phase === S.LINK)
    return (
      <Modal title="Link this profile?" close={cancel} size="sm">
        <div className="ui-section">
          <p>
            Link this profile and any existing API keys to GitHub account ID{' '}
            <strong>{state.accountId}</strong>?
          </p>
          <Notice tone={TONE.INFO}>
            Only this GitHub account can use this profile. Your wallet and
            spending limits stay the same.
          </Notice>
          <FormActions>
            <Button onClick={cancel}>Not now</Button>
            <Button variant={V.PRIMARY} onClick={() => send(A.LINK)}>
              Link this profile
            </Button>
          </FormActions>
        </div>
      </Modal>
    );
  return null;
}

function useLoginState() {
  const [state, setState] = useState<LoginState>({ phase: S.CHECK });
  useEffect(() => {
    const bridge = window.desktopLogin;
    if (!bridge) {
      setState({ phase: S.FAILED });
      return;
    }
    let changed = false;
    const stop = bridge.subscribe((next) => {
      changed = true;
      setState(next);
    });
    void bridge.read().then(
      (next) => {
        if (!changed) setState(next);
      },
      () => {
        if (!changed) setState({ phase: S.FAILED });
      },
    );
    return () => {
      changed = true;
      stop();
    };
  }, []);
  return state;
}

export function BuyerWelcome({ children }: { children: ReactNode }) {
  const [light] = useState(prefersLightTheme);
  const state = useLoginState();
  if (state.phase === S.ACTIVE)
    return (
      <Account.Provider value={state.accountId}>{children}</Account.Provider>
    );
  const busy =
    state.phase === S.CHECK ||
    state.phase === S.WAIT ||
    state.phase === S.ENDING;
  return (
    <main
      style={themeStyle(light)}
      className={'app desktop-frame buyer-welcome' + (light ? ' light' : '')}
    >
      {state.phase === S.RECOVERY ? (
        <DesktopWalletProvider>
          <FundsRecovery network={state.network} close={() => send(A.RETURN)} />
        </DesktopWalletProvider>
      ) : (
        <div className="buyer-welcome-body">
          <img src="./assets/brand/vortex.png" alt="" />
          <h1>Welcome to Gyblos</h1>
          <p>Sign in to chat with models and manage your API keys.</p>
          {state.phase === S.FAILED && (
            <Notice tone={TONE.DANGER}>
              Could not verify your session. Please try again.
            </Notice>
          )}
          {state.phase === S.MISMATCH && (
            <Notice tone={TONE.WARNING}>
              Use the GitHub account linked to this profile.
            </Notice>
          )}
          <Button
            variant={V.PRIMARY}
            disabled={busy || !window.desktopLogin}
            onClick={() => send(A.START)}
          >
            <span className="buyer-github-mark" aria-hidden="true" />
            {state.phase === S.ENDING
              ? 'Signing out…'
              : busy
                ? 'Please wait…'
                : 'Continue with GitHub'}
          </Button>
          <small>
            <LockSimple aria-hidden="true" /> Sellers can’t see your GitHub
            username.
          </small>
        </div>
      )}
      <DeviceDialog state={state} />
    </main>
  );
}

export function BuyerAccount() {
  const accountId = useContext(Account);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const close = () => {
    setAll(false);
    setOpen(false);
  };
  return (
    <Section
      title="Buyer account"
      icon={<GithubLogo size={16} weight="bold" />}
    >
      <div className="preview-settings-rows">
        <div>
          <span>
            GitHub ID {accountId}
            <small className="ui-help-text">Signed in on this device.</small>
          </span>
          <Button variant={V.SECONDARY} onClick={() => setOpen(true)}>
            Manage session
          </Button>
        </div>
      </div>
      {open && (
        <Modal
          title={all ? 'Sign out everywhere?' : 'Your session'}
          close={close}
          size="sm"
        >
          <div className="ui-section">
            <p>
              {all
                ? 'Other devices will sign out when their current session expires.'
                : 'Sign in again with the same GitHub account to use this profile.'}{' '}
              Gyblos will restart. Active answers may stop and tokens already
              used may still cost money.
            </p>
            <FormActions>
              {all ? (
                <>
                  <Button onClick={close}>Cancel</Button>
                  <Button variant={V.DANGER} onClick={() => send(A.ALL)}>
                    Confirm sign out
                  </Button>
                </>
              ) : (
                <>
                  <Button onClick={() => setAll(true)}>
                    Sign out everywhere
                  </Button>
                  <Button variant={V.PRIMARY} onClick={() => send(A.LOGOUT)}>
                    Sign out here
                  </Button>
                </>
              )}
            </FormActions>
          </div>
        </Modal>
      )}
    </Section>
  );
}
