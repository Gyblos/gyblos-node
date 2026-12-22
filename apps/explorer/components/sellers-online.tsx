import { SELLERS_ONLINE } from '../lib/constants';
import { getSellersOnlineHistory } from '../lib/network-history';
import { requestNetwork } from '../lib/request-network';
import { requestNow } from '../lib/request-now';
import { requestTimeZone } from '../lib/request-time-zone';
import { SellersOnlineChart } from './sellers-online-chart';
import { SectionTitle, Unavailable } from './ui';

const TITLE = 'Sellers online';
const HELP =
  'Node IDs with an accepted presence in each 5-minute slot, averaged over the day. Close to, but not the same as, the sellers online now.';

export async function SellersOnlineHistory() {
  const { format } = await requestTimeZone();
  const { network } = await requestNetwork();
  const history = await getSellersOnlineHistory(
    requestNow(),
    format.zone,
    network,
  );
  if (history.error)
    return <Unavailable title={TITLE} anchors={[SELLERS_ONLINE.anchor]} />;
  return (
    <section>
      <SectionTitle id={SELLERS_ONLINE.anchor} title={TITLE} help={HELP} />
      <SellersOnlineChart days={history.days} />
    </section>
  );
}
