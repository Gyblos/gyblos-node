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
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import { Skeleton } from './components/ui/skeleton';
import { BRAND_NAMES, UI } from './constants';
import type { Connection } from './data';
import { DataTable, type Column } from './DataTable';
import { ACTION, useInteractions } from './interactions';
import { ModelName } from './ModelMark';
import { FundingBadge, Rates } from './ModelPrice';
import { ProviderDialog } from './ProviderDialog';
import type { Model } from './useChat';
import { creditAmount, fundingLabel } from './view';
import { Welcome } from './Welcome';
import type { Props } from './Workspace';

const symbols = {
  [PROVIDERS.OPENAI]: ChatGptIcon,
  [PROVIDERS.OPENROUTER]: Route01Icon,
  [PROVIDERS.ANTHROPIC]: ClaudeIcon,
};
const prices = [
  ['Input', 'inputMicrosPerMillion'],
  ['Cached input', 'cachedInputMicrosPerMillion'],
  ['Output', 'outputMicrosPerMillion'],
] as const;
const modelColumns: Column<Model>[] = [
  {
    label: 'Model',
    value: (model) => model.id,
    cell: (model) => (
      <ModelName model={model.id}>
        <span className="data-sub">{BRAND_NAMES[model.owned_by]}</span>
        <span className="block max-w-[31vw] whitespace-normal @2xl/table:hidden">
          <Rates model={model} />
        </span>
      </ModelName>
    ),
  },
  {
    label: 'Funding',
    value: (model) => fundingLabel(model.funding),
    cell: (model) => <FundingBadge model={model} />,
  },
];
function modelPrices(models: Model[]): Column<Model>[] {
  return prices
    .filter(([, rate]) => models.some((model) => model[rate] !== undefined))
    .map(([name, rate]) => ({
      label: name,
      className: 'hidden text-right tabular-nums @2xl/table:table-cell',
      value: (model) => model[rate] ?? null,
      cell: (model) => {
        const price = model[rate];
        return price === undefined ? '—' : creditAmount(price);
      },
    }));
}
function Network(props: Props) {
  const models = props.models?.data.filter(
    (model) => model.funding !== FUNDING.EXTERNAL,
  );
  return (
    <Card className="gap-0 py-0">
      <DataTable
        label="Gyblos models"
        noun="models"
        title={
          <span className="flex items-center gap-2">
            <img src="/vortex.png" alt="" className="size-6" />
            Gyblos
          </span>
        }
        description={
          !models
            ? 'Checking models…'
            : models.length
              ? models.length +
                ' available ' +
                (models.length === 1 ? 'model' : 'models') +
                (modelPrices(models).length
                  ? '. Prices in USD per 1M tokens.'
                  : '')
              : 'No models currently available'
        }
        rows={models ?? []}
        rowKey={(model) => model.id}
        text={(model) => model.id + ' ' + fundingLabel(model.funding)}
        columns={[
          ...modelColumns,
          ...modelPrices(models ?? []),
          {
            label: 'Copy',
            hideLabel: true,
            className: 'w-12 text-right',
            cell: (model) => (
              <Copy text={model.id} compact label={'Copy ' + model.id} />
            ),
          },
        ]}
        action={
          <a
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-primary hover:underline"
            href="#playground"
          >
            Playground
            <Icon icon={ArrowRight02Icon} data-icon="inline-end" />
          </a>
        }
        empty={
          !models && (
            <div className="px-5 pb-5">
              <Skeleton className="h-9" />
            </div>
          )
        }
      />
      <Welcome {...props} />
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
