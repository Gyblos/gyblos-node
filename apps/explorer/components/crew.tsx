import Link from 'next/link';

import { CREW } from '../lib/constants';
import type { OfferedModel, Seller } from '../lib/discovery';
import { getDiscovery } from '../lib/discovery-render';
import { usdPerMtok } from '../lib/figures';
import { modelView, type CatalogModels } from '../lib/model-catalog';
import type { ExplorerQuery } from '../lib/paging';
import {
  githubByNode,
  orderSellers,
  sellerHref,
  SELLERS_EMPTY,
} from '../lib/seller-identity';
import { ModelLogo } from './model-logo';
import { RobotPortrait } from './robot';
import { sellerLabel } from './seller-cell';
import { EmptyPanel, PricePair, Unavailable } from './ui';

function Offer({
  model,
  others,
  models,
}: {
  model: OfferedModel;
  others: number;
  models: Readonly<CatalogModels>;
}) {
  return (
    <>
      <span className="flex min-w-0 items-center gap-[7px] font-medium">
        <span className="-mx-1.5 -my-0.5 [&>span]:bg-transparent">
          <ModelLogo
            modelId={model.modelId}
            view={modelView(models, model.modelId)}
          />
        </span>
        <span className="truncate" title={model.modelId}>
          {model.modelId}
        </span>
        {others ? (
          <span className="shrink-0 font-normal text-dim">+{others}</span>
        ) : null}
      </span>
      <span className="mt-[3px] flex gap-3 text-xs leading-[18px] md:gap-2 md:max-lg:[&_.text-dim]:hidden lg:gap-3">
        <PricePair
          input={usdPerMtok(model.pricing.inputAtomicPerMtok)}
          output={usdPerMtok(model.pricing.outputAtomicPerMtok)}
        />
      </span>
    </>
  );
}

const offering = (seller: Seller) => seller.models.length > 0;

export async function Crew({ query }: { query: ExplorerQuery }) {
  const snapshot = await getDiscovery();
  if (snapshot.error) return <Unavailable />;
  const accounts = githubByNode(snapshot.network);
  const sellers = orderSellers(snapshot.sellers, snapshot.generatedAt)
    .filter(offering)
    .slice(0, CREW.sellers);
  if (!sellers.length) return <EmptyPanel>{SELLERS_EMPTY.noOffers}</EmptyPanel>;
  return (
    <ul className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:grid md:grid-cols-5 md:gap-2.5 md:overflow-visible md:px-0 lg:gap-4">
      {sellers.map((seller, index) => (
        <li
          key={seller.nodeId}
          data-key={seller.nodeId}
          className="min-w-0 flex-[0_0_172px] snap-start"
        >
          <Link
            href={sellerHref(seller.nodeId, query)}
            title={`Seller ${sellerLabel(seller.nodeId, accounts.get(seller.nodeId) ?? null)}`}
            data-surface=""
            className="group block overflow-hidden rounded-lg bg-panel"
          >
            <RobotPortrait nodeId={seller.nodeId} delay={index * CREW.blinkS} />
            <span className="block px-3.5 pt-3 pb-3.5 md:max-lg:px-3 md:max-lg:pt-[11px] md:max-lg:pb-3">
              <Offer
                model={seller.models[0]!}
                others={seller.models.length - 1}
                models={snapshot.models}
              />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
