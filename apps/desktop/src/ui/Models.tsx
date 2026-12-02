// Uses the approved compact catalog layout with the existing selection and network policies.
import { Globe } from '@phosphor-icons/react';
import { useState } from 'react';

import { ActionButton } from './ActionButton';
import { matchesCatalog, type ModelFilter } from './catalog-state';
import { CatalogOffers } from './CatalogOffers';
import { MODEL_FILTER, MODELS } from './constants';
import { ChoiceMenu } from './Management';
import { Modal } from './Modal';
import { priceRange } from './model-price';
import type { CatalogModel } from './model-types';
import { ModelImage } from './ModelImage';
import { NetworkCatalogPanel, useNetworkCatalog } from './NetworkCatalog';
import { Badge, List, ListRow, PagePanel, RowCopy, SearchField } from './UI';

type ModelsProps = {
  networkModels: readonly CatalogModel[];
  auto: {
    policy: Pick<
      import('@gyblos/protocol/buyer-api').BuyerApiPolicy,
      'payer' | 'maxAtomic'
    > | null;
    buyerModels: readonly string[];
    paid: boolean;
    selected: boolean;
    choose(name: string): void;
  } | null;
  selected: string;
  onSelect(model: CatalogModel): void;
  catalog: ReturnType<typeof useNetworkCatalog>;
};
export function Models({
  selected,
  onSelect,
  catalog,
  networkModels,
  auto,
}: ModelsProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ModelFilter>(MODEL_FILTER.ALL);
  const [network, setNetwork] = useState(false);
  function chooseOffer(offer: CatalogModel) {
    setNetwork(false);
    onSelect(offer);
  }
  const offers = networkModels.filter((model) =>
    matchesCatalog(model, query, filter),
  );
  return (
    <PagePanel>
      <div className="ui-toolbar">
        <SearchField
          label="Search catalog"
          placeholder="Search models"
          value={query}
          onValueChange={setQuery}
        />
        <CatalogFilter filter={filter} change={setFilter} />
        <ActionButton
          icon={<Globe size={16} />}
          label="Find network models"
          onClick={() => setNetwork(true)}
        />
      </div>
      <CatalogOffers
        policy={auto?.policy}
        models={offers}
        selected={selected}
        automatic={!!auto?.selected}
        buyerModels={auto?.buyerModels ?? []}
        paid={!!auto?.paid}
        onAuto={(name) => auto?.choose(name)}
        onSelect={(id) => {
          const offer = offers.find((row) => row.id === id);
          if (offer) chooseOffer(offer);
        }}
      />
      {network && (
        <Modal title="Find network models" close={() => setNetwork(false)}>
          <div className="ui-section">
            <NetworkCatalogPanel
              snapshot={catalog.searchResult}
              onLookup={catalog.lookup}
              onSelect={chooseOffer}
              selected={selected}
            />
          </div>
        </Modal>
      )}
    </PagePanel>
  );
}

function CatalogFilter({
  filter,
  change,
}: {
  filter: ModelFilter;
  change(value: ModelFilter): void;
}) {
  return (
    <ChoiceMenu
      label="Model filter"
      value={filter}
      options={Object.values(MODEL_FILTER)}
      onChange={(value) => {
        const next = Object.values(MODEL_FILTER).find(
          (option) => option === value,
        );
        if (next) change(next);
      }}
    />
  );
}
