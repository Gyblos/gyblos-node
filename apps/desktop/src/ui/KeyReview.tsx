import { USDC_API_ACTION } from '../usdc-api-model';
import { StatePanel } from './Management';
import { Button } from './UI';
import type { useUsdcApiKeys } from './useUsdcApiKeys';

export function BuyerMissing({ onPayments }: { onPayments(): void }) {
  return (
    <StatePanel
      title="Connect your USDC buyer"
      description="Start the local buyer to create API keys."
      action={<Button onClick={onPayments}>Open Billing</Button>}
    />
  );
}

export function KeyReview({
  api: { state, run },
  onPayments,
}: {
  api: ReturnType<typeof useUsdcApiKeys>;
  onPayments(): void;
}) {
  if (!state.snapshot?.stopped) return null;
  return (
    <StatePanel
      title="Spending needs review"
      description="Resolve the pending operation to use your keys."
      action={
        <Button
          onClick={() =>
            void run({ action: USDC_API_ACTION.CHECK_PAYMENTS }).then(
              (result) => {
                if (!result || result.snapshot?.stopped) onPayments();
              },
            )
          }
        >
          Review payments
        </Button>
      }
    />
  );
}
