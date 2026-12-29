import {
  ArrowRight02Icon,
  ChatGptIcon,
  ClaudeIcon,
  PlusSignIcon,
  Route01Icon,
  ShieldKeyIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { FUNDING, PROVIDER_URLS, PROVIDERS, type External } from '../constants';
import { isExternal } from '../contract';
import { Copy, Icon, PageHeader } from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Button } from './components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import { Skeleton } from './components/ui/skeleton';
import { BRAND_NAMES, UI } from './constants';
import type { Connection } from './data';
import { ACTION, useInteractions } from './interactions';
import { FundingBadge, Rates } from './ModelPrice';
import { ProviderDialog } from './ProviderDialog';
import { Welcome } from './Welcome';
import type { Props } from './Workspace';

const symbols = {
  [PROVIDERS.OPENAI]: ChatGptIcon,
  [PROVIDERS.OPENROUTER]: Route01Icon,
  [PROVIDERS.ANTHROPIC]: ClaudeIcon,
};
function Network(props: Props) {
  const models = props.models?.data.filter(
    (model) => model.funding !== FUNDING.EXTERNAL,
  );
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-5">
        <CardTitle>
          <span className="flex items-center gap-2">
            <img src="/vortex.png" alt="" className="size-6" />
            Gyblos
          </span>
        </CardTitle>
        <CardDescription>
          {!models
            ? 'Checking models…'
            : models.length
              ? models.length +
                ' available ' +
                (models.length === 1 ? 'model' : 'models')
              : 'No models currently available'}
        </CardDescription>
        <CardAction>
          <a
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary hover:underline"
            href="#playground"
          >
            Playground
            <Icon icon={ArrowRight02Icon} data-icon="inline-end" />
          </a>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        {!models && (
          <div className="px-5 pb-5">
            <Skeleton className="h-9" />
          </div>
        )}
        {models?.map((item) => (
          <div
            className="flex min-w-0 items-center gap-3 border-t px-5 py-3"
            key={item.id}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <code className="select-all">{item.id}</code>
              <Rates model={item} />
            </div>
            <FundingBadge model={item} />
            <Copy text={item.id} compact label={'Copy ' + item.id} />
          </div>
        ))}
        <Welcome {...props} />
      </CardContent>
    </Card>
  );
}
function Connections({
  items,
  select,
}: {
  items: Connection[];
  select: (provider: External) => void;
}) {
  const activity = useInteractions();
  return (
    <Card className="gap-0 pb-0">
      <CardHeader className="pb-5">
        <CardTitle>Bring your own key</CardTitle>
        <CardDescription>
          Route requests by model prefix. Gyblos never switches providers
          automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0">
        {Object.keys(PROVIDER_URLS)
          .filter(isExternal)
          .map((provider) => {
            const current = items.find((item) => item.provider === provider);
            const name = BRAND_NAMES[provider];
            const id = provider + '/' + current?.model;
            return (
              <div
                key={provider}
                className="flex min-w-0 flex-wrap items-center gap-3 border-t px-4 py-4 sm:px-5"
              >
                <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-card">
                  <Icon icon={symbols[provider]} size={UI.large} />
                </span>
                <div className="min-w-0 flex-1 basis-28">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <strong>{name}</strong>
                    {current && (
                      <code className="text-muted-foreground">
                        ••••{current.tail}
                      </code>
                    )}
                  </div>
                  {current ? (
                    <div className="flex min-w-0 items-center gap-1">
                      <code className="min-w-0">{id}</code>
                      <Copy
                        text={id}
                        compact
                        label={'Copy ' + name + ' model'}
                      />
                    </div>
                  ) : (
                    <p className="mt-0.5 text-[13px]">
                      Use your {name} API key
                    </p>
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={(current ? 'Manage ' : 'Connect ') + name}
                  onClick={() => {
                    if (!current) activity?.action(ACTION.CONNECT);
                    select(provider);
                  }}
                >
                  {!current && (
                    <Icon icon={PlusSignIcon} data-icon="inline-start" />
                  )}
                  {current ? 'Manage' : 'Connect'}
                </Button>
              </div>
            );
          })}
      </CardContent>
    </Card>
  );
}
export function Providers(props: Props) {
  const [active, select] = useState<External>();
  const items = props.account.connections;
  return (
    <>
      <PageHeader
        title="Providers"
        description="Choose which services your apps can reach through Gyblos."
      />
      <Network {...props} />
      <Connections items={items} select={select} />
      <Alert role="note">
        <Icon icon={ShieldKeyIcon} />
        <AlertDescription>
          External requests go directly from the gateway to the selected
          provider. Your provider key is never passed to a Gyblos seller.
          Configure spending limits with the provider.
        </AlertDescription>
      </Alert>
      {active && (
        <ProviderDialog
          provider={active}
          current={items.find((item) => item.provider === active)}
          close={() => select(undefined)}
          refresh={props.refresh}
        />
      )}
    </>
  );
}
