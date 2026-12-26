import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { PATHS } from '../constants';
import { Loading, Logo, Notice, WorkspaceContext } from './common';
import { UI } from './constants';
import {
  call,
  catalog,
  consoleClient,
  errorText,
  overview,
  trial,
  unauthorized,
  type Catalog,
  type Summary,
  type Trial,
} from './data';
import { SignIn } from './SignIn';
import { Workspace } from './Workspace';

import './base.css';
import './console.css';
import './panels.css';

function useTabRefresh(signedIn: boolean, refresh: () => void) {
  useEffect(() => {
    if (!signedIn) return;
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    const interval = window.setInterval(onVisible, UI.refreshEvery);
    document.addEventListener('visibilitychange', onVisible);
    const events =
      typeof BroadcastChannel === 'undefined'
        ? undefined
        : new BroadcastChannel(PATHS.root);
    if (events) events.onmessage = refresh;
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      events?.close();
    };
  }, [signedIn, refresh]);
}
async function buyerData(
  client: ReturnType<typeof consoleClient>,
  signal: AbortSignal,
  setModels: (data: Catalog) => void,
  setCredit: (value: Trial | undefined) => void,
) {
  const list = client
    .call(PATHS.availability, catalog, undefined, signal)
    .then((data) => {
      if (!signal.aborted) setModels(data);
    })
    .catch(() => {
      if (!signal.aborted)
        setModels({ data: [], connected: false, loginRequired: false });
    });
  const grants = client
    .call(PATHS.trial, trial, undefined, signal)
    .then((data) => {
      if (!signal.aborted) setCredit(data);
    })
    .catch(() => {
      if (!signal.aborted) setCredit(undefined);
    });
  await Promise.all([list, grants]);
}
function useSession() {
  const [account, set] = useState<Summary | null>();
  const [models, setModels] = useState<Catalog>();
  const [credit, setCredit] = useState<Trial>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const workspace = useRef<string>(undefined);
  const active = useRef<AbortController>(undefined);
  const clear = useCallback(() => {
    active.current?.abort();
    workspace.current = undefined;
    set(null);
    setModels(undefined);
    setCredit(undefined);
    setError('');
    setLoading(false);
  }, []);
  const refresh = useCallback(() => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const signal = controller.signal;
    setLoading(true);
    async function load() {
      try {
        const info = await call(PATHS.summary, overview, undefined, signal);
        if (signal.aborted) return;
        if (workspace.current !== info.workspace) {
          setModels(undefined);
          setCredit(undefined);
          workspace.current = info.workspace;
        }
        const client = consoleClient(info.workspace);
        set(info);
        setError('');
        await buyerData(client, signal, setModels, setCredit);
      } catch (problem) {
        if (signal.aborted) return;
        if (unauthorized(problem)) {
          clear();
          return;
        }
        setError(errorText(problem));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
  }, [clear]);
  useEffect(() => {
    refresh();
    return () => active.current?.abort();
  }, [refresh]);
  useTabRefresh(!!account, refresh);
  async function signout() {
    try {
      await consoleClient(account?.workspace).send(PATHS.signout, {});
      notifyTabs();
      clear();
      window.location.hash = '';
    } catch (problem) {
      if (unauthorized(problem)) {
        clear();
        return;
      }
      setError(errorText(problem));
    }
  }
  return { account, models, credit, error, loading, refresh, signout };
}
function notifyTabs() {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(PATHS.root);
  channel.postMessage(null);
  channel.close();
}
function App() {
  const state = useSession();
  const approved = useCallback(() => {
    notifyTabs();
    state.refresh();
  }, [state.refresh]);
  if (state.account === null) return <SignIn onSuccess={approved} />;
  if (!state.account)
    return (
      <main className="init">
        <Logo />
        {state.error ? (
          <>
            <Notice text={state.error} />
            <button className="primary" onClick={state.refresh}>
              Try again
            </button>
          </>
        ) : (
          <Loading label="Opening gateway" />
        )}
      </main>
    );
  return (
    <WorkspaceContext
      key={state.account.workspace}
      value={state.account.workspace}
    >
      <Workspace
        {...state}
        account={state.account}
        signout={() => void state.signout()}
      />
    </WorkspaceContext>
  );
}
const container = document.getElementById('app');
if (container) createRoot(container).render(<App />);
