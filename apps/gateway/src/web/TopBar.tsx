import { RefreshIcon } from '@hugeicons/core-free-icons';

import { sharedStatus } from './access';
import { AddCredits } from './AddCredits';
import { IconAction } from './common';
import { Badge } from './components/ui/badge';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from './components/ui/breadcrumb';
import { Separator } from './components/ui/separator';
import { SidebarTrigger } from './components/ui/sidebar';
import { PAGES, type Page } from './constants';
import type { Catalog, Summary, Trial } from './data';

interface Status {
  models?: Catalog;
  credit?: Trial;
  gatewayOnly: boolean;
}
function GatewayStatus({ models, credit, gatewayOnly }: Status) {
  const shared = models?.shared && sharedStatus(models.data, credit);
  const connected = shared
    ? shared.free || shared.welcome
    : gatewayOnly || models?.connected;
  const status = shared
    ? shared.label
    : gatewayOnly
      ? 'Gateway online'
      : !models
        ? 'Checking models'
        : connected
          ? 'Buyer connected'
          : 'Buyer unavailable';
  return (
    <Badge variant={connected ? 'success' : models ? 'warning' : 'secondary'}>
      <span className="size-1.5 rounded-full bg-current" />
      {status}
    </Badge>
  );
}
export function TopBar({
  page,
  account,
  loading,
  refresh,
  status,
}: {
  page: Page;
  account: Summary;
  loading: boolean;
  refresh: () => void;
  status: Status;
}) {
  return (
    <div
      data-slot="top-bar"
      className="flex h-15 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-6"
    >
      <div className="flex min-w-0 items-center gap-3">
        <SidebarTrigger />
        <Separator
          orientation="vertical"
          className="hidden data-[orientation=vertical]:h-4 sm:block"
        />
        <Breadcrumb>
          <BreadcrumbList>
            <BreadcrumbItem className="hidden sm:inline-flex">
              <BreadcrumbLink href="#overview">Gateway</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="hidden sm:inline-flex" />
            <BreadcrumbItem>
              <BreadcrumbPage>{PAGES[page]}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div className="flex shrink-0 items-center gap-2 sm:gap-4">
        <GatewayStatus {...status} />
        {account.creditsEnabled && page !== 'credits' && <AddCredits compact />}
        <IconAction
          icon={RefreshIcon}
          label="Refresh data"
          pending={loading}
          onClick={refresh}
        />
      </div>
    </div>
  );
}
