import { MissingPage } from '../../../components/missing-page';
import { PAGES } from '../../../lib/constants';

export default function TransactionNotFound() {
  return (
    <MissingPage
      title="Transaction not found"
      reason="No Gyblos channel transaction with this address is in the chain index."
      list={{ href: PAGES.transactions, label: 'All transactions' }}
      otherNetwork
    />
  );
}
