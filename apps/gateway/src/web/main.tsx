import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { PATHS } from '../constants';
import { Loading, Logo, Notice } from './common';
import { UI } from './constants';
import {
  call,
  catalog,
  errorText,
  overview,
  send,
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

function useSession() {
  const [account, set] = useState<Summary | null>();
  const [models, setModels] = useState<Catalog>();
  const [credit, setCredit] = useState<Trial>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController>(undefined);
  const clear = useCallback(() => {
    active.current?.abort();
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
        set(info);
        setError('');
        const list = call(PATHS.availability, catalog, undefined, signal)
          .then((data) => {
            if (!signal.aborted) setModels(data);
          })
          .catch(() => {
            if (!signal.aborted) setModels({ data: [], connected: false });
          });
        const grants = call(PATHS.trial, trial, undefined, signal)
          .then((data) => {
            if (!signal.aborted) setCredit(data);
          })
          .catch(() => {
            if (!signal.aborted) setCredit(undefined);
          });
        await Promise.all([list, grants]);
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
  const signedIn = !!account;
  useEffect(() => {
    if (!signedIn) return;
    const interval = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, UI.refreshEvery);
    return () => window.clearInterval(interval);
  }, [signedIn, refresh]);
  async function signout() {
    try {
      await send(PATHS.signout, {});
      clear();
      window.location.hash = '';
    } catch (problem) {
      setError(errorText(problem));
    }
  }
  return { account, models, credit, error, loading, refresh, signout };
}
function App() {
  const state = useSession();
  if (state.account === null) return <SignIn onSuccess={state.refresh} />;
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
    <Workspace
      {...state}
      account={state.account}
      signout={() => void state.signout()}
    />
  );
}
const container = document.getElementById('app');
if (container) createRoot(container).render(<App />);
