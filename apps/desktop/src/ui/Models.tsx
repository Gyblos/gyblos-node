// Uses the approved compact catalog layout with the existing selection and network policies.
import { Check, Globe } from '@phosphor-icons/react';
import { useState } from 'react';

import { ActionButton } from './ActionButton';
import {
  catalogCategories,
  categoryLabel,
  matchesCatalog,
  type ModelFilter,
} from './catalog-state';
import { CatalogOffers } from './CatalogOffers';
import { MODEL_FILTER } from './constants';
import { Dropdown } from './Dropdown';
import { Modal } from './Modal';
import type { CatalogModel } from './model-types';
import { NetworkCatalogPanel, useNetworkCatalog } from './NetworkCatalog';
import { MenuItem, PagePanel, SearchField } from './UI';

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
        <CatalogFilter
          models={networkModels}
          filter={filter}
          change={setFilter}
        />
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
  models,
  filter,
  change,
}: {
  models: readonly CatalogModel[];
  filter: ModelFilter;
  change(value: ModelFilter): void;
}) {
  const categories = catalogCategories(models);
  const selected = filter.categories.map(categoryLabel);
  if (filter.freeOnly) selected.unshift('Free');
  const title =
    selected.length > 1
      ? selected.length + ' filters'
      : (selected[0] ?? 'All models');
  return (
    <Dropdown
      label="Model filter"
      className="ui-select-trigger"
      trigger={title}
      searchLabel="Search model filters"
    >
      {(close, query) => {
        const options = categories.filter((category) =>
          categoryLabel(category)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
        );
        return (
          <>
            <MenuItem
              label="All models"
              onClick={() => {
                change(MODEL_FILTER.ALL);
                close();
              }}
            />
            <MenuItem
              label="Free"
              role="menuitemcheckbox"
              checked={filter.freeOnly}
              trailing={filter.freeOnly && <Check size={16} />}
              onClick={() => change({ ...filter, freeOnly: !filter.freeOnly })}
            />
            {options.map((category) => {
              const checked = filter.categories.includes(category);
              return (
                <MenuItem
                  key={category}
                  label={categoryLabel(category)}
                  role="menuitemcheckbox"
                  checked={checked}
                  trailing={checked && <Check size={16} />}
                  onClick={() =>
                    change({
                      ...filter,
                      categories: checked
                        ? filter.categories.filter((item) => item !== category)
                        : [...filter.categories, category],
                    })
                  }
                />
              );
            })}
            {!options.length && query && (
              <p className="dropdown-note" role="status">
                No matching categories
              </p>
            )}
          </>
        );
      }}
    </Dropdown>
  );
}
