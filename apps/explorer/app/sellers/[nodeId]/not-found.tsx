import { TextLink } from '../../../components/board/text-link';
import { PAGES } from '../../../lib/constants';

export default function SellerNotFound() {
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6">
      <h1 className="text-title-2-medium">Seller not found</h1>
      <p className="mt-3 text-sm text-muted">
        No seller with this NodeId in the index or in the collector&apos;s data.
      </p>
      <TextLink
        variant="quiet"
        className="mt-4 inline-block text-sm underline-offset-2"
        href={PAGES.sellers}
      >
        See the sellers in the explorer
      </TextLink>
    </div>
  );
}
