import { MissingPage } from '../components/missing-page';

export default function NotFound() {
  return (
    <MissingPage
      title="Page not found"
      reason="The explorer has no page at this address."
    />
  );
}
