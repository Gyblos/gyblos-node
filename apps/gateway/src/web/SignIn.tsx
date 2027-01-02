import {
  ArrowRight02Icon,
  ArrowUpRight01Icon,
  GithubIcon,
} from '@hugeicons/core-free-icons';
import { cn } from '#lib/utils';
import { useEffect, useRef, useState } from 'react';

import { GITHUB_WEB, LIMITS, PATHS, STATUS } from '../constants';
import { githubStart, loginOptions } from './access';
import { Art } from './Art';
import { Copy, ExternalLink, Icon, Loading, Logo, Notice } from './common';
import { Badge } from './components/ui/badge';
import { Button, buttonVariants } from './components/ui/button';
import { Field, FieldGroup, FieldLabel } from './components/ui/field';
import { Input } from './components/ui/input';
import { BRAND, UI } from './constants';
import {
  call,
  completed,
  consoleClient,
  device,
  errorText,
  ok,
  ServiceError,
  type Device,
} from './data';
import { PrivacyChoice, usePrivacy, type Preferences } from './Privacy';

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
        className={cn(
          buttonVariants({ variant: 'github', size: 'signIn' }),
          'mt-[16px] w-full',
        )}
      >
        <Icon icon={GithubIcon} data-icon="inline-start" />
        Open GitHub
        <Icon icon={ArrowUpRight01Icon} data-icon="inline-end" />
      </a>
      <div className="wait">
        <Loading label="Waiting for approval" />
        <Button type="button" size="sm" variant="link" onClick={cancel}>
          Cancel
        </Button>
      </div>
      <p className="small">
        Keep this tab open. Only enter a code you requested here.
      </p>
    </>
  );
}
function useOptions() {
  const [options, set] = useState<ReturnType<typeof loginOptions> | null>();
  const [attempt, change] = useState(0);
  useEffect(() => {
    const stop = new AbortController();
    void call(
      PATHS.device,
      { parse: loginOptions },
      undefined,
      AbortSignal.any([stop.signal, AbortSignal.timeout(UI.signInTimeout)]),
    )
      .then((result) => {
        if (!stop.signal.aborted) set(result);
      })
      .catch(() => {
        if (!stop.signal.aborted) set(null);
      });
    return () => stop.abort();
  }, [attempt]);
  function retry() {
    set(undefined);
    change((number) => number + 1);
  }
  return { options, retry };
}
function Username({
  login,
  change,
}: {
  login: string;
  change: (name: string) => void;
}) {
  return (
    <FieldGroup className="mt-6">
      <Field>
        <FieldLabel htmlFor="github-login">GitHub username</FieldLabel>
        <Input
          id="github-login"
          required
          value={login}
          autoComplete="username"
          placeholder="Username"
          onChange={(event) => change(event.target.value)}
        />
      </Field>
    </FieldGroup>
  );
}
function SignInIntro({ code, open }: { code: boolean; open?: boolean }) {
  return (
    <>
      <h1>{open && !code ? 'Get started with Gyblos' : 'Sign in to Gyblos'}</h1>
      <p>
        {code
          ? 'Use a one-time GitHub code to connect your buyer for free models.'
          : open
            ? 'Run a model in the Playground, create an API key and track your usage.'
            : 'Try models, manage API keys and track your usage in one place.'}
      </p>
    </>
  );
}
function loginRevision({ status, busy, failed, blocked, client }: Preferences) {
  if (!status?.enabled || !status.allowed || busy || failed || blocked)
    return undefined;
  client.login();
  return status.revision;
}
function Form({
  start,
  busy,
  access,
}: {
  start: (web: boolean, login?: string, revision?: string) => void;
  busy: boolean;
  access: ReturnType<typeof useOptions>;
}) {
  const [login, setLogin] = useState('');
  const [code, setCode] = useState(false);
  const { options, retry } = access;
  const privacy = usePrivacy(options?.analytics);
  if (options === undefined)
    return <Loading label="Checking sign-in options" />;
  if (!options)
    return (
      <div className="grid gap-4">
        <Notice text="Could not load sign-in options." />
        <Button type="button" variant="outline" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  const web = options.github && !code;
  const username = !web && options.multiple;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        start(web, username ? login : undefined, loginRevision(privacy));
      }}
    >
      <SignInIntro open={options.open} code={code} />
      {username && <Username login={login} change={setLogin} />}
      {options.analytics && <PrivacyChoice value={privacy} />}
      <Button
        variant="github"
        size="signIn"
        className="mt-[29px] w-full"
        type="submit"
        disabled={busy}
      >
        {busy ? (
          <Loading label={web ? 'Opening GitHub' : 'Requesting a code'} />
        ) : (
          <>
            <Icon icon={GithubIcon} data-icon="inline-start" />
            {code ? 'Request a code' : 'Continue with GitHub'}
            <Icon icon={ArrowRight02Icon} data-icon="inline-end" />
          </>
        )}
      </Button>
      {options.github && options.device && (
        <Button
          type="button"
          variant="link"
          className="mt-3 w-full"
          disabled={busy}
          onClick={() => setCode(!code)}
        >
          {code
            ? 'Back to GitHub sign-in'
            : options.open
              ? 'Use a device code instead'
              : 'Use a device code for free models'}
        </Button>
      )}
      {options.open ? (
        web && <p className="help">No card, wallet or device code required.</p>
      ) : (
        <p className="help">Only existing or invited accounts can sign in.</p>
      )}
    </form>
  );
}
function useGitHubFailure(setError: (message: string) => void) {
  useEffect(() => {
    if (
      window.location.pathname + window.location.search !==
      GITHUB_WEB.failure
    )
      return;
    setError('GitHub sign-in could not be completed. Please try again.');
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.hash,
    );
  }, [setError]);
}
export function SignIn({ onSuccess }: { onSuccess: () => void }) {
  const access = useOptions();
  const [ticket, setTicket] = useState<Device>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fail = useRef((message: string) => {
    setTicket(undefined);
    setError(message);
  });
  useApproval(ticket, onSuccess, fail.current);
  useGitHubFailure(setError);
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
  async function start(web: boolean, login?: string, revision?: string) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const signal = AbortSignal.timeout(UI.signInTimeout);
      if (web) {
        window.location.assign(await githubStart(signal, revision));
        return;
      }
      const client = consoleClient(undefined, revision);
      setTicket(await client.call(PATHS.device, device, { login }, signal));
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
          {access.options && (
            <Badge variant="secondary">
              {access.options.open ? 'Free access' : 'Private pilot'}
            </Badge>
          )}
        </div>
        <div className="sign-main">
          {ticket ? (
            <Pending ticket={ticket} cancel={() => void cancel()} />
          ) : (
            <Form
              access={access}
              busy={busy}
              start={(web, login, revision) => void start(web, login, revision)}
            />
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
