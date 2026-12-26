import {
  ArrowRight02Icon,
  ArrowUpRight01Icon,
  GithubIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { LIMITS, PATHS, STATUS } from '../constants';
import { Art } from './Art';
import { Copy, ExternalLink, Icon, Loading, Logo, Notice } from './common';
import { BRAND, UI } from './constants';
import {
  call,
  completed,
  device,
  errorText,
  ok,
  ServiceError,
  setup,
  type Device,
} from './data';

function useApproval(
  ticket: Device | undefined,
  onSuccess: () => void,
  fail: (text: string) => void,
) {
  useEffect(() => {
    if (!ticket) return;
    const stop = new AbortController();
    const deadline = Date.now() + ticket.expiresIn * LIMITS.second;
    let timer: number;
    async function poll() {
      if (stop.signal.aborted) return;
      if (Date.now() >= deadline) {
        fail('This code expired. Request another one to continue.');
        return;
      }
      try {
        const result = await call(PATHS.login, completed, {}, stop.signal);
        if ('ok' in result) {
          onSuccess();
          return;
        }
        timer = window.setTimeout(() => void poll(), LIMITS.loginPoll);
      } catch (error) {
        if (stop.signal.aborted) return;
        if (
          error instanceof TypeError ||
          (error instanceof ServiceError && error.status >= STATUS.SERVER)
        ) {
          timer = window.setTimeout(() => void poll(), LIMITS.loginPoll);
          return;
        }
        fail(errorText(error));
      }
    }
    timer = window.setTimeout(() => void poll(), LIMITS.loginPoll);
    return () => {
      stop.abort();
      window.clearTimeout(timer);
    };
  }, [ticket, onSuccess, fail]);
}
function Pending({ ticket, cancel }: { ticket: Device; cancel: () => void }) {
  return (
    <>
      <h1>Confirm on GitHub</h1>
      <p>
        Copy this one-time code and enter it on GitHub to finish signing in.
      </p>
      <div className="device-code">
        <code>{ticket.userCode}</code>
        <Copy text={ticket.userCode} label="Copy code" />
      </div>
      <a
        href={ticket.url}
        target="_blank"
        rel="noopener noreferrer"
        className="github"
      >
        <Icon icon={GithubIcon} />
        Open GitHub
        <Icon icon={ArrowUpRight01Icon} size={UI.small} />
      </a>
      <div className="wait">
        <Loading label="Waiting for approval" />
        <button className="text" onClick={cancel}>
          Cancel
        </button>
      </div>
      <p className="muted small">
        Keep this tab open. Only enter a code you requested here.
      </p>
    </>
  );
}
function Form({
  start,
  busy,
}: {
  start: (login?: string) => void;
  busy: boolean;
}) {
  const [login, setLogin] = useState('');
  const [multiple, setMultiple] = useState(false);
  useEffect(() => {
    void call(PATHS.device, setup)
      .then((config) => setMultiple(config.multiple))
      .catch(() => setMultiple(true));
  }, []);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        start(multiple ? login : undefined);
      }}
    >
      <h1>Sign in to Gyblos</h1>
      <p>Try models, manage API keys and track your usage in one place.</p>
      {multiple && (
        <label>
          GitHub username
          <input
            required
            value={login}
            autoComplete="username"
            placeholder="Username"
            onChange={(event) => setLogin(event.target.value)}
          />
        </label>
      )}
      <button className="github" type="submit" disabled={busy}>
        {busy ? (
          <Loading label="Requesting a code" />
        ) : (
          <>
            <Icon icon={GithubIcon} size={UI.large} />
            Continue with GitHub
            <Icon icon={ArrowRight02Icon} />
          </>
        )}
      </button>
      <p className="help">Only invited GitHub accounts can sign in.</p>
    </form>
  );
}
export function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const [ticket, setTicket] = useState<Device>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fail = useRef((message: string) => {
    setTicket(undefined);
    setError(message);
  });
  useApproval(ticket, onSuccess, fail.current);
  async function cancel() {
    setTicket(undefined);
    setBusy(true);
    try {
      await call(
        PATHS.login,
        ok,
        { cancel: true },
        AbortSignal.timeout(UI.signInTimeout),
      );
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
    }
  }
  async function start(login?: string) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const data = await call(
        PATHS.device,
        device,
        { login },
        AbortSignal.timeout(UI.signInTimeout),
      );
      setTicket(data);
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="sign-in">
      <section className="sign-form">
        <div className="sign-head">
          <Logo />
          <span className="pilot">Private pilot</span>
        </div>
        <div className="sign-main">
          {ticket ? (
            <Pending ticket={ticket} cancel={() => void cancel()} />
          ) : (
            <Form busy={busy} start={(login) => void start(login)} />
          )}
          <Notice text={error} />
        </div>
        <div className="sign-foot">
          <span>Gyblos Gateway</span>
          <div>
            <ExternalLink href={BRAND.docs}>Docs</ExternalLink>
            <ExternalLink href={BRAND.source}>GitHub</ExternalLink>
          </div>
        </div>
      </section>
      <Art />
    </main>
  );
}
