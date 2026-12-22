import { MissingPage } from '../../../components/missing-page';
import { PAGES } from '../../../lib/constants';

export default function ModelNotFound() {
  return (
    <MissingPage
      title="Model not found"
      reason="This address does not name a model."
      list={{ href: PAGES.models, label: 'All models' }}
      otherNetwork
    />
  );
}
