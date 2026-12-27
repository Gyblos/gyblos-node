import { MissingPage } from '../../../components/missing-page';
import { PAGES } from '../../../lib/constants';

export default function ChannelNotFound() {
  return (
    <MissingPage
      title="Channel not found"
      reason="No Gyblos payment channel with this address is in the chain index."
      list={{ href: PAGES.transactions, label: 'All transactions' }}
      otherNetwork
    />
  );
}
