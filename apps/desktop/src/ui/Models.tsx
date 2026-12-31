// Uses the approved compact catalog layout with the existing selection and network policies.
import { useState } from 'react';

import { ActionButton } from './ActionButton';
import { CatalogOffers } from './CatalogOffers';
import { Globe } from './Icons';
import { Modal } from './Modal';
import type { CatalogModel } from './model-types';
import type { AutoSeller } from './ModelMenu';
import { NetworkCatalogPanel, useNetworkCatalog } from './NetworkCatalog';
import { PagePanel, SearchField } from './UI';

type ModelsProps = {
  networkModels: readonly CatalogModel[];
  auto:
    | (AutoSeller & {
        policy: Pick<
          import('@gyblos/protocol/buyer-api').BuyerApiPolicy,
          'payer' | 'maxAtomic'
        > | null;
        selected: boolean;
      })
    | null;
  selected: string;
  sellersOf: string | undefined;
  onSellers(name: string | undefined): void;
  onSelect(model: CatalogModel): void;
  catalog: ReturnType<typeof useNetworkCatalog>;
};
export function Models({
  selected,
  sellersOf,
  onSellers,
  onSelect,
  catalog,
  networkModels,
  auto,
}: ModelsProps) {
  const [query, setQuery] = useState('');
  const [network, setNetwork] = useState(false);
  function chooseOffer(offer: CatalogModel) {
    setNetwork(false);
    onSelect(offer);
  }
  return (
    <PagePanel>
      <div className="ui-toolbar">
        <SearchField
          label="Search catalog"
          placeholder="Search models"
          value={query}
          onValueChange={setQuery}
        />
        <ActionButton
          icon={<Globe size={16} />}
          label="Find network models"
          onClick={() => setNetwork(true)}
        />
      </div>
      <CatalogOffers
        policy={auto?.policy}
        models={networkModels}
        name={sellersOf}
        onOpen={onSellers}
        query={query}
        clearQuery={() => setQuery('')}
        selected={selected}
        automatic={!!auto?.selected}
        buyerModels={auto?.buyerModels ?? []}
        onAuto={(name) => auto?.choose(name)}
        onSelect={(id) => {
          const offer = networkModels.find((row) => row.id === id);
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
