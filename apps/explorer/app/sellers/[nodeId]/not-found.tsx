import { MissingPage } from '../../../components/missing-page';
import { PAGES } from '../../../lib/constants';

export default function SellerNotFound() {
  return (
    <MissingPage
      title="Seller not found"
      reason="No seller with this node ID is in the index or in the receipts."
      list={{ href: PAGES.sellers, label: 'All sellers' }}
      otherNetwork
    />
  );
}
