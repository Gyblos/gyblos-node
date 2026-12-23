import Link from 'next/link';

import { NETWORKS } from '../lib/config';
import { PAGES } from '../lib/constants';
import { requestNetwork } from '../lib/request-network';
import { CONTROL_BUTTON } from './board/button';
import { Icon } from './board/icon';
import { BackIcon } from './icons';
import { OtherNetworkLink } from './other-network-link';
import { WRAP } from './page-frame';
import { LostRobot } from './robot';
import { SearchButton } from './site-search';

const HOME = { href: PAGES.network, label: 'Network' };

export async function MissingPage({
  title,
  reason,
  list = HOME,
  otherNetwork = false,
}: {
  title: string;
  reason: string;
  list?: { href: string; label: string };
  otherNetwork?: boolean;
}) {
  const { network, mainnetOpen } = await requestNetwork();
  const other =
    network.id === NETWORKS.mainnet.id ? NETWORKS.devnet : NETWORKS.mainnet;
  const offered =
    otherNetwork && (other.id === NETWORKS.devnet.id || mainnetOpen);
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className={`${WRAP} grid justify-items-center gap-1.5 py-18 text-center outline-none`}
    >
      <LostRobot />
      <h1 className="mt-2.5 text-xl font-medium">{title}</h1>
      <p className="max-w-md text-muted">
        {offered ? `${reason} It may be on the other network.` : reason}
      </p>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <Link href={list.href} className={CONTROL_BUTTON}>
          <Icon icon={BackIcon} className="size-3.5" />
          {list.label}
        </Link>
        {offered ? <OtherNetworkLink id={other.id} /> : null}
        <SearchButton />
      </div>
    </main>
  );
}
