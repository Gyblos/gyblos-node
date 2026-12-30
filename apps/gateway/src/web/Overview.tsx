import {
  Activity01Icon,
  AiChat02Icon,
  ArrowRight02Icon,
  CheckmarkCircle02Icon,
  GiftIcon,
  Key01Icon,
  Layers01Icon,
  Plug01Icon,
  PlusSignIcon,
  Wallet01Icon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { WELCOME_STATUS } from '@gyblos/config/desktop-login';

import { FUNDING, LIMITS } from '../constants';
import { canClaim } from './access';
import { History } from './Activity';
import { amount, Icon, PageHeader, Snippet } from './common';
import { buttonVariants } from './components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import { Progress } from './components/ui/progress';
import { Separator } from './components/ui/separator';
import { Skeleton } from './components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from './components/ui/toggle-group';
import { UI } from './constants';
import type { Day } from './data';
import { useInteractions } from './interactions';
import { UsageChart } from './UsageChart';
import {
  calendar,
  creditAmount,
  firstRequest,
  firstScope,
  measures,
} from './view';
import type { Props } from './Workspace';

function GettingStarted({ account, models, credit }: Props) {
  const activity = useInteractions();
  const first = account.keys.every((key) => key.revoked);
  const gatewayOnly = account.buyer === false || models?.buyer === false;
  const scope =
    gatewayOnly && models ? firstScope(account.keys, models.data) : undefined;
  const list = !gatewayOnly || scope?.ready;
  const needsKey = first || (scope && !scope.ready);
  const empty = gatewayOnly && models?.data.length === 0;
  const offer = account.shared && canClaim(credit);
  const sharedIntro =
    account.shared && models
      ? models.data.some((model) => model.funding === FUNDING.FREE)
        ? first
          ? 'Try a free model in the Playground or create an API key for your app. No card or wallet required.'
          : undefined
        : models.data.some((model) => model.funding === FUNDING.WELCOME)
          ? 'You can use welcome credit in the Playground or with any active API key. This example lists models without using credit.'
          : offer
            ? 'You can claim welcome credit for eligible models in Providers. This example only lists models.'
            : 'Free models are temporarily unavailable. Refresh the catalog later or connect your own provider.'
      : undefined;
  return (
    <Card
      className={
        list
          ? 'grid items-center gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]'
          : undefined
      }
    >
      <CardHeader className="gap-3 lg:pr-0">
        <CardTitle>
          {first ? 'Make your first request' : 'Connect your app'}
        </CardTitle>
        <CardDescription>
          {sharedIntro ??
            scope?.description ??
            (first
              ? 'Try a model in the browser, or create an API key to call the gateway from your app.'
              : 'Set GYBLOS_API_KEY in your environment, then run the example in your terminal.')}
        </CardDescription>
        <div className="flex flex-wrap items-center gap-4 pt-1">
          <a
            href={empty ? '#providers' : '#playground'}
            className={buttonVariants()}
          >
            <Icon
              icon={empty ? Plug01Icon : AiChat02Icon}
              data-icon="inline-start"
            />
            {empty ? 'Connect a provider' : 'Open Playground'}
          </a>
          <a
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary hover:underline"
            href={needsKey ? '#keys/new' : '#keys'}
          >
            <Icon icon={Key01Icon} size={UI.small} />
            {needsKey ? 'Create API key' : 'Manage keys'}
          </a>
        </div>
      </CardHeader>
      {list && (
        <CardContent className="min-w-0 lg:pl-0">
          <Snippet
            onCopied={() => activity?.copy('cURL')}
            label="cURL"
            text={firstRequest(account.apiOrigin, models?.data)}
          />
        </CardContent>
      )}
    </Card>
  );
}
function Stats({ days }: { days: Day[] }) {
  const info = measures(days);
  const coverage = info.metered === info.total;
  return (
    <Card className="py-0">
      <CardContent className="stats grid grid-cols-1 divide-y px-0 min-[30rem]:grid-cols-3 min-[30rem]:divide-x min-[30rem]:divide-y-0">
        <div className="summary-cell">
          <span className="flex items-center gap-2">
            <span className="hidden sm:inline-flex">
              <Icon icon={Activity01Icon} size={UI.normal} />
            </span>
            Requests
          </span>
          <strong>{amount(info.total)}</strong>
          <small>{amount(info.success)} successful</small>
        </div>
        <div className="summary-cell">
          <span className="flex items-center gap-2">
            <span className="hidden sm:inline-flex">
              <Icon icon={Layers01Icon} />
            </span>
            Total tokens
          </span>
          <strong>{amount(info.tokens)}</strong>
          <small>
            {coverage
              ? amount(info.input) + ' in · ' + amount(info.output) + ' out'
              : info.metered + ' metered requests'}
          </small>
        </div>
        <div className="summary-cell">
          <span className="flex items-center gap-2">
            <span className="hidden sm:inline-flex">
              <Icon icon={CheckmarkCircle02Icon} />
            </span>
            Success rate
          </span>
          <strong>
            {info.total
              ? ((UI.pct * info.success) / info.total).toFixed(1) + '%'
              : '—'}
          </strong>
          <small>
            {amount(info.total - info.success)} failed or incomplete
          </small>
        </div>
      </CardContent>
    </Card>
  );
}
function WelcomeLink({ credit, account }: Pick<Props, 'credit' | 'account'>) {
  if (
    !account.shared ||
    credit?.state !== WELCOME_STATUS.GRANTED ||
    credit.remaining === undefined
  )
    return null;
  return (
    <a
      className="flex items-center gap-2.5 hover:text-primary"
      href="#providers"
    >
      <Icon icon={GiftIcon} />
      Welcome credit
      <strong className="ml-auto tabular-nums">
        {creditAmount(credit.remaining)}
      </strong>
    </a>
  );
}

function Allowance({
  today,
  account,
  models,
  credit,
}: Props & { today: number }) {
  const count = models?.data.length;
  const active = account.keys.filter((key) => !key.revoked).length;
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>Daily allowance</CardTitle>
        <CardDescription>Resets at midnight UTC</CardDescription>
      </CardHeader>
      <CardContent className="grid flex-1 content-start gap-3">
        <span className="text-sm tabular-nums text-muted-foreground">
          <strong className="text-2xl text-foreground">{amount(today)}</strong>{' '}
          / {amount(account.limit)} requests
        </span>
        <Progress
          max={account.limit}
          value={today}
          aria-label="Daily requests used"
        />
        <Separator className="my-2" />
        <WelcomeLink account={account} credit={credit} />
        {account.creditsEnabled && (
          <a
            className="flex items-center gap-2.5 hover:text-primary"
            href="#credits"
          >
            <Icon icon={Wallet01Icon} />
            Inference credits
            <span className="ml-auto">
              <Icon icon={ArrowRight02Icon} size={UI.small} />
            </span>
          </a>
        )}
        <a
          className="flex items-center gap-2.5 hover:text-primary"
          href="#keys"
        >
          <Icon icon={Key01Icon} />
          Active API keys
          <strong className="ml-auto tabular-nums">{active}</strong>
        </a>
        <a
          className="flex items-center gap-2.5 hover:text-primary"
          href="#providers"
        >
          <Icon icon={Plug01Icon} />
          Available models
          {count === undefined ? (
            <Skeleton className="ml-auto h-4 w-6" />
          ) : (
            <strong className="ml-auto tabular-nums">{count}</strong>
          )}
        </a>
      </CardContent>
      <CardFooter className="py-3.5">
        <a
          className="flex w-full items-center justify-between text-[13px] font-medium text-primary hover:underline"
          href="#providers"
        >
          {(
            account.shared
              ? canClaim(credit)
              : credit?.state === WELCOME_STATUS.ELIGIBLE
          )
            ? 'Review welcome credit'
            : 'Manage providers'}
          <Icon icon={ArrowRight02Icon} size={UI.normal} />
        </a>
      </CardFooter>
    </Card>
  );
}
function Volume({ days }: { days: Day[] }) {
  const hasUsage = days.some((day) => day.total > 0);
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle>Request volume</CardTitle>
          <CardDescription>Daily requests · UTC</CardDescription>
        </div>
        {hasUsage && (
          <CardAction className="flex flex-wrap items-center gap-3 self-center text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-xs bg-primary" />
              Successful
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-xs bg-destructive" />
              Failed or incomplete
            </span>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="grid flex-1">
        {hasUsage ? (
          <UsageChart days={days} />
        ) : (
          <Empty className="py-5">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Icon icon={Activity01Icon} />
              </EmptyMedia>
              <EmptyTitle>No requests in this period</EmptyTitle>
              <EmptyDescription>
                Run a model in Playground or send a request from your app to see
                daily usage here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

export function Overview(props: Props) {
  const { account } = props;
  const [length, change] = useState<number>(UI.week);
  const days = calendar(account.now, account.days, length);
  const today = days.at(-1)?.total ?? 0;
  const empty = !account.recent.length;
  return (
    <>
      <PageHeader
        title="Overview"
        description="Usage across your Gyblos keys and Playground."
      >
        {!empty && (
          <a className={buttonVariants()} href="#keys/new">
            <Icon icon={PlusSignIcon} data-icon="inline-start" />
            Create API key
          </a>
        )}
      </PageHeader>
      {empty && <GettingStarted {...props} />}
      <section className="grid min-w-0 gap-4" aria-labelledby="usage-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="usage-title">Usage</h2>
          <ToggleGroup
            aria-label="Usage period"
            value={[String(length)]}
            onValueChange={(values) => {
              const range = [UI.week, LIMITS.month].find(
                (day) => String(day) === values[0],
              );
              if (range) change(range);
            }}
          >
            {[UI.week, LIMITS.month].map((count) => (
              <ToggleGroupItem key={count} value={String(count)}>
                {count} days
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <Stats days={days} />
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(17rem,1fr)]">
          <Volume days={days} />
          <Allowance today={today} {...props} />
        </div>
      </section>
      {!empty && <History preview rows={account.recent.slice(0, UI.spark)} />}
    </>
  );
}
