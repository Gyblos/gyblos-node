import Link from 'next/link';

import { requestNetwork } from '../lib/request-network';
import { BrandMark } from './brand-mark';
import { NetworkSelect } from './network-select';
import { WRAP } from './page-frame';
import { SiteNav } from './site-nav';
import { SiteSearch } from './site-search';

export async function SiteHeader() {
  const { network, mainnetOpen } = await requestNetwork();
  return (
    <header className="border-b border-line">
      <div className={`${WRAP} flex h-12 items-center md:h-14 md:gap-2.5`}>
        <Link
          href="/"
          aria-label="Gyblos Explorer home"
          className="flex shrink-0 items-center gap-[7px] md:mr-1 lg:mr-3.5"
        >
          <BrandMark className="size-6 text-mark" />
          <span className="text-base font-medium md:max-lg:hidden">Gyblos</span>
        </Link>
        <SiteNav />
        <SiteSearch />
        <NetworkSelect selected={network.id} mainnetOpen={mainnetOpen} />
      </div>
    </header>
  );
}
