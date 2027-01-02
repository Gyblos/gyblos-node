import {
  Activity01Icon,
  AiChat02Icon,
  ArrowUpDownIcon,
  ArrowUpRight01Icon,
  BookOpen01Icon,
  DashboardSquare02Icon,
  Key01Icon,
  Logout01Icon,
  Plug01Icon,
  ServerIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { useEffect, useState, type ReactNode } from 'react';

import { PATHS } from '../constants';
import { Activity } from './Activity';
import { Icon, Logo, Notice } from './common';
import { Avatar, AvatarFallback } from './components/ui/avatar';
import { Badge } from './components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './components/ui/dropdown-menu';
import { Separator } from './components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from './components/ui/sidebar';
import { BRAND, PAGES, type Page } from './constants';
import { Credits, useBalance } from './Credits';
import type { Catalog, Summary, Trial } from './data';
import { Interactions } from './interactions';
import { Keys } from './Keys';
import { Overview } from './Overview';
import { Playground } from './Playground';
import { usePrivacy } from './Privacy';
import { PrivacyMenu } from './PrivacyMenu';
import { Providers } from './Providers';
import { SidebarCredits } from './SidebarCredits';
import { TopBar } from './TopBar';
import { visibleCatalog, workspacePage } from './view';

const nav = {
  overview: DashboardSquare02Icon,
  playground: AiChat02Icon,
  keys: Key01Icon,
  providers: Plug01Icon,
  activity: Activity01Icon,
  credits: Wallet01Icon,
};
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

function Pages({
  title,
  items,
  page,
}: {
  title: string;
  items: Page[];
  page: Page;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{title}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((name) => (
            <SidebarMenuItem key={name}>
              <SidebarMenuButton
                isActive={page === name}
                tooltip={PAGES[name]}
                render={
                  <a
                    href={'#' + name}
                    aria-label={PAGES[name]}
                    aria-current={page === name ? 'page' : undefined}
                    onClick={() => setOpenMobile(false)}
                  />
                }
              >
                <Icon icon={nav[name]} />
                <span className="group-data-[collapsible=icon]:hidden">
                  {PAGES[name]}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
function Account({ login, signout }: { login: string; signout: () => void }) {
  const { setOpenMobile } = useSidebar();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<SidebarMenuButton size="lg" />}>
        <span className="sr-only">Account menu for </span>
        <Avatar aria-hidden="true">
          <AvatarFallback>{login.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span className="grid min-w-0 flex-1 text-left group-data-[collapsible=icon]:sr-only">
          <strong className="truncate">{login}</strong>
          <span className="text-xs text-muted-foreground">
            Personal workspace
          </span>
        </span>
        <span className="group-data-[collapsible=icon]:hidden">
          <Icon icon={ArrowUpDownIcon} />
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Signed in with GitHub</DropdownMenuLabel>
          <DropdownMenuItem
            render={<a href="#keys" onClick={() => setOpenMobile(false)} />}
          >
            <Icon icon={Key01Icon} />
            Manage keys
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={signout}>
          <Icon icon={Logout01Icon} />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function BrandHeader({ shared }: { shared?: boolean }) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarHeader className="h-16 justify-center px-5 group-data-[collapsible=icon]:px-0">
      <div className="flex items-center gap-3 group-data-[collapsible=icon]:justify-center">
        <a
          href="#overview"
          aria-label="Gyblos home"
          onClick={() => setOpenMobile(false)}
        >
          <span className="group-data-[collapsible=icon]:hidden">
            <Logo />
          </span>
          <img
            src="/vortex.png"
            className="brand-mark hidden group-data-[collapsible=icon]:block"
            alt=""
          />
        </a>
        <Badge
          variant="accent"
          className="group-data-[collapsible=icon]:hidden"
        >
          {shared ? 'Shared' : 'Pilot'}
        </Badge>
      </div>
    </SidebarHeader>
  );
}
function Navigation({
  privacy,
  page,
  account,
  signout,
  credits,
}: Pick<Shell, 'account' | 'signout'> & {
  credits: ReactNode;
  page: Page;
  privacy: ReturnType<typeof usePrivacy>;
}) {
  const resources = [
    { label: 'Documentation', href: BRAND.docs, icon: BookOpen01Icon },
    {
      label: 'API health',
      href: account.apiOrigin + PATHS.apiHealth,
      icon: ServerIcon,
    },
  ];
  return (
    <Sidebar>
      <BrandHeader shared={account.shared} />
      <SidebarContent className="px-1">
        <nav aria-label="Workspace">
          <Pages
            title="Workspace"
            items={['overview', 'playground', 'activity']}
            page={page}
          />
          <Pages
            title="Configuration"
            items={
              account.creditsEnabled
                ? ['keys', 'providers', 'credits']
                : ['keys', 'providers']
            }
            page={page}
          />
        </nav>
      </SidebarContent>
      <SidebarFooter className="gap-3 p-3">
        {credits}
        <SidebarMenu>
          {account.analytics && <PrivacyMenu value={privacy} />}
          {resources.map(({ href, label, icon }) => (
            <SidebarMenuItem key={label}>
              <SidebarMenuButton
                tooltip={label}
                render={
                  <a
                    href={href}
                    aria-label={label}
                    rel="noreferrer noopener"
                    target="_blank"
                  />
                }
              >
                <Icon icon={icon} />
                <span className="flex-1 group-data-[collapsible=icon]:hidden">
                  {label}
                </span>
                <span className="group-data-[collapsible=icon]:hidden">
                  <Icon icon={ArrowUpRight01Icon} />
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
        <Separator />
        <SidebarMenu>
          <SidebarMenuItem>
            <Account login={account.login} signout={signout} />
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function Panel({
  page,
  adding,
  funds,
  ...props
}: Props & {
  page: Page;
  adding: boolean;
  funds: ReturnType<typeof useBalance>;
}) {
  switch (page) {
    case 'credits':
      return <Credits {...funds} refresh={props.refresh} adding={adding} />;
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
  const [hash, setHash] = useState(window.location.hash);
  const page = workspacePage(hash, props.account.creditsEnabled === true);
  useEffect(() => {
    const update = () => {
      setHash(window.location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  useEffect(() => {
    document.title = PAGES[page] + ' | Gyblos Gateway';
  }, [page]);
  const { models, account, loading, refresh, error, signout } = props;
  const funds = useBalance(
    account.workspace,
    account.now,
    account.creditsEnabled === true,
  );
  const privacy = usePrivacy(account.analytics, account.workspace);
  const gatewayOnly = account.buyer === false || models?.buyer === false;
  const credit = gatewayOnly ? undefined : props.credit;
  const available =
    models &&
    visibleCatalog(
      account.shared ? { ...models, shared: true } : models,
      account.creditsEnabled === true,
      account.buyer,
      props.credit,
    );
  const notice =
    error ||
    (!gatewayOnly && models?.loginRequired
      ? 'Your hosted buyer session expired. Sign out and sign in again to use Gyblos models.'
      : '');
  const status = { models: available, gatewayOnly, credit: props.credit };
  return (
    <Interactions value={privacy.client}>
      <SidebarProvider>
        <Navigation
          {...{ privacy, account, page, signout }}
          credits={
            <SidebarCredits
              credit={credit}
              enabled={account.creditsEnabled === true}
              available={funds.balance?.availableMicros}
            />
          }
        />
        <SidebarInset className={page === 'playground' ? 'h-dvh' : undefined}>
          <TopBar {...{ page, account, loading, refresh, status }} />
          <div className="page-main">
            <Notice text={notice} />
            <Panel
              page={page}
              adding={hash === '#credits/add'}
              funds={funds}
              {...props}
              models={available}
              credit={credit}
            />
          </div>
        </SidebarInset>
      </SidebarProvider>
    </Interactions>
  );
}
