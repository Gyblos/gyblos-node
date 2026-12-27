import { MissingPage } from '../../../components/missing-page';

export default function AddressNotFound() {
  return (
    <MissingPage
      title="Address not found"
      reason="This is not a valid Solana address."
    />
  );
}
