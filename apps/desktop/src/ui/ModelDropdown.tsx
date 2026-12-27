// Quick model selection for chat; the full catalog remains a separate screen.
import { useState } from 'react';

import type { BuyerFunding } from '../funding/model';
import { AddFundsDialog } from './BuyerFunding';
import { MODEL_SOURCE } from './constants';
import { Dropdown } from './Dropdown';
import { CaretDown } from './Icons';
import { chatModelFamily } from './model-mark';
import { pickedPriceKnown, priceRange, usdPerMtok } from './model-price';
import { modelTitle } from './model-title';
import type { ModelOption } from './model-types';
import { ModelMark } from './ModelMark';
import { ModelMenu, type AutoSeller } from './ModelMenu';
import { OfferComparison } from './SellerStrategies';
import { Swap } from './Swap';
import { Badge } from './UI';

export type { ModelOption } from './model-types';

function priceLabel(model: ModelOption) {
  return model.free
    ? 'Free'
    : `${usdPerMtok(model.input)} in, ${usdPerMtok(model.output)} out / 1M tokens`;
}

type PickerProps = {
  model: ModelOption;
  models: readonly ModelOption[];
  onSelect: (id: string) => void;
  onBrowse: () => void;
  toolbar?: boolean;
  label?: string;
  showBrowse?: boolean;
  networkOnly?: boolean;
  funding?: BuyerFunding | null;
  refreshFunding?(): void;
  auto?: AutoSeller;
};
export function ModelDropdown(props: PickerProps) {
  const { model, models, funding } = props;
  const [comparison, setComparison] = useState<string>();
  const [opening, setOpening] = useState(0);
  const [addingFunds, setAddingFunds] = useState(false);
  const network =
    props.networkOnly ||
    models.some((item) => item.source === MODEL_SOURCE.ANNOUNCED);
  const ordered = network
    ? models
    : [model, ...models.filter((item) => item.id !== model.id)];
  return (
    <>
      {comparison && (
        <OfferComparison
          name={comparison}
          offers={models.filter((item) => item.name === comparison)}
          selected={model.id}
          close={() => setComparison(undefined)}
          choose={(id) => {
            setComparison(undefined);
            props.onSelect(id);
          }}
        />
      )}
      {addingFunds && (
        <AddFundsDialog
          payer={funding?.payer}
          description="Your draft stays in the chat."
          close={() => setAddingFunds(false)}
        />
      )}
      <Dropdown
        panelClassName="preview-model-menu gy-picker"
        onOpen={() => {
          setOpening(opening + 1);
          props.refreshFunding?.();
        }}
        searchLabel="Search models"
        label={
          props.label ??
          (props.toolbar ? 'Choose chat model' : 'Choose composer model') +
            ': ' +
            model.name
        }
        className={props.toolbar ? 'model-picker' : 'ui-model-trigger'}
        trigger={<PickerTrigger {...props} network={network} />}
      >
        {(close, query) => (
          <ModelMenu
            opening={opening}
            model={model}
            models={ordered}
            auto={props.auto}
            query={query}
            showBrowse={props.showBrowse ?? true}
            networkOnly={!!props.networkOnly}
            close={close}
            onSelect={props.onSelect}
            onCompare={setComparison}
            onAddFunds={() => setAddingFunds(true)}
            onBrowse={props.onBrowse}
          />
        )}
      </Dropdown>
    </>
  );
}

function PickerTrigger({
  model,
  models,
  network,
}: Pick<PickerProps, 'model' | 'models'> & {
  network: boolean;
}) {
  const family = chatModelFamily(model);
  return (
    <>
      <ModelMark key={family} family={family} name={model.name} />
      <Swap>{modelTitle(model.name)}</Swap>
      {model.automatic ? (
        <Badge>Auto</Badge>
      ) : !pickedPriceKnown(model, models, network) ? null : model.free ? (
        <Badge>Free</Badge>
      ) : (
        <span className="model-trigger-price" title={priceLabel(model)}>
          {priceRange(model)} /M
        </span>
      )}
      <CaretDown
        size={12}
        weight="bold"
        className="preview-trigger-caret"
        aria-hidden="true"
      />
    </>
  );
}
