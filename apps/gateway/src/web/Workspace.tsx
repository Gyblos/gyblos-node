import {
  Activity01Icon,
  AiChat02Icon,
  BookOpen01Icon,
  DashboardSquare02Icon,
  Key01Icon,
  Logout01Icon,
  Plug01Icon,
  RefreshIcon,
} from '@hugeicons/core-free-icons';
import { useEffect, useState } from 'react';

import { Activity } from './Activity';
import { ExternalLink, Icon, Logo, Notice } from './common';
import { BRAND, PAGES, type Page } from './constants';
import type { Catalog, Summary, Trial } from './data';
import { Keys } from './Keys';
import { Overview } from './Overview';
import { Playground } from './Playground';
import { Providers } from './Providers';

const nav = {
  overview: DashboardSquare02Icon,
  playground: AiChat02Icon,
  keys: Key01Icon,
  providers: Plug01Icon,
  activity: Activity01Icon,
};
function current() {
  const value = window.location.hash.slice(1).split('/')[0];
  return (
    Object.keys(PAGES).find((page): page is Page => page === value) ??
    'overview'
  );
}
export interface Props {
  account: Summary;
  models?: Catalog;
  credit?: Trial;
  refresh: () => void;
}
interface Shell extends Props {
  error: string;
  loading: boolean;
  signout: () => void;
}
function Sidebar({
  page,
  login,
  signout,
}: {
  page: Page;
  login: string;
  signout: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="brand">
        <a href="#overview" aria-label="Gyblos home">
          <Logo />
        </a>
        <span className="pilot">Pilot</span>
      </div>
      <nav aria-label="Workspace">
        {Object.entries(nav).map(([name, icon]) => {
          const text = Object.entries(PAGES).find(([key]) => key === name)?.[1];
          return (
            <a
              key={name}
              href={'#' + name}
              aria-current={page === name ? 'page' : undefined}
            >
              <Icon icon={icon} />
              {text}
            </a>
          );
        })}
      </nav>
      <div className="rail-bottom">
        <div className="docs">
          <Icon icon={BookOpen01Icon} />
          <ExternalLink href={BRAND.docs}>Documentation</ExternalLink>
        </div>
        <div className="account">
          <div className="avatar">{login.slice(0, 2).toUpperCase()}</div>
          <div className="identity">
            <strong>{login}</strong>
            <span>Personal workspace</span>
          </div>
          <button
            className="icon-button"
            title="Sign out"
            aria-label="Sign out"
            onClick={signout}
          >
            <Icon icon={Logout01Icon} />
          </button>
        </div>
      </div>
    </aside>
  );
}
function Panel({ page, ...props }: Props & { page: Page }) {
  switch (page) {
    case 'keys':
      return <Keys {...props} />;
    case 'providers':
      return <Providers {...props} />;
    case 'activity':
      return <Activity account={props.account} />;
    case 'playground':
      return <Playground {...props} />;
    case 'overview':
      return <Overview {...props} />;
  }
}
export function Workspace(props: Shell) {
  const [page, setPage] = useState<Page>(current);
  useEffect(() => {
    const update = () => {
      setPage(current());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  useEffect(() => {
    document.title = PAGES[page] + ' · Gyblos Gateway';
  }, [page]);
  const { models, account, loading, refresh, error, signout } = props;
  const connected = models?.connected;
  const status = !models
    ? 'Checking buyer'
    : connected
      ? 'Buyer connected'
      : 'Buyer unavailable';
  return (
    <div className={'layout page-' + page}>
      <Sidebar login={account.login} page={page} signout={signout} />
      <main className="workspace">
        <header className="top">
          <div className="crumb">
            Gateway<span>/</span>
            <strong>{PAGES[page]}</strong>
          </div>
          <div className="toolbar">
            <span className={'status ' + (connected ? 'good' : '')}>
              <i />
              {status}
            </span>
            <button
              className={'icon-button ' + (loading ? 'spin' : '')}
              title="Refresh"
              aria-label="Refresh data"
              disabled={loading}
              onClick={refresh}
            >
              <Icon icon={RefreshIcon} />
            </button>
            <button
              className="icon-button signout"
              aria-label="Sign out"
              onClick={signout}
            >
              <Icon icon={Logout01Icon} />
            </button>
          </div>
        </header>
        <div className="content">
          <Notice
            text={
              error ||
              (models?.loginRequired
                ? 'Your hosted buyer session expired. Sign out and sign in again to use Gyblos models.'
                : '')
            }
          />
          <Panel page={page} {...props} />
        </div>
      </main>
    </div>
  );
}
