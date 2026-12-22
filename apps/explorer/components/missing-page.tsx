import { NETWORKS } from '../lib/config';
import { PAGES } from '../lib/constants';
import { requestNetwork } from '../lib/request-network';
import { cx } from './board/cx';
import { SURFACE } from './board/styles';
import { TextLink } from './board/text-link';
import { OtherNetworkLink } from './other-network-link';
import { PageFrame } from './page-frame';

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
    <PageFrame title={title}>
      <div className={cx(SURFACE.panel, 'mt-4 grid gap-4 p-5')}>
        <p className="text-sm text-muted">
          {offered ? `${reason} It may be on the other network.` : reason}
        </p>
        <div className="flex flex-wrap gap-4">
          <TextLink href={list.href}>{list.label}</TextLink>
          {offered ? <OtherNetworkLink id={other.id} /> : null}
        </div>
      </div>
    </PageFrame>
  );
}
