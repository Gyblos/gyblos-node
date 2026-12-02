import { DEVNET, MAINNET } from '@gyblos/config/network';
import { MAINNET_PILOT_MAX_USDC_ATOMIC } from '@gyblos/core/constants';

import { PREVIEW, PREVIEW_FUNDING, PREVIEW_QUERY } from './constants';

declare global {
  interface Window {
    previewFunds?: { atomic: number; open: boolean };
  }
}

export function previewFundingAtomic(mode: string | null) {
  if (mode === PREVIEW_FUNDING.READY || mode === PREVIEW_FUNDING.CHECKING)
    return PREVIEW_FUNDING.READY_ATOMIC;
  if (mode === PREVIEW_FUNDING.UNDER) return PREVIEW_FUNDING.UNDER_ATOMIC;
  if (mode === PREVIEW_FUNDING.CAP)
    return Number(MAINNET_PILOT_MAX_USDC_ATOMIC);
  return 0;
}

export function previewMainnet() {
  const query = new URLSearchParams(location.search);
  return (
    query.get(PREVIEW_QUERY.NETWORK) === PREVIEW_QUERY.NETWORK_MAINNET ||
    query.get(PREVIEW_QUERY.TESTNET) === PREVIEW_QUERY.TESTNET_HIDDEN
  );
}

export function previewFunding(payer: string) {
  return {
    balance: async () => {
      const query = new URLSearchParams(location.search);
      const mode = query.get('funding');
      if (mode === PREVIEW_FUNDING.CHECKING) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, PREVIEW.balanceCheckDelayMs);
        });
      }
      return {
        network: previewMainnet() ? MAINNET : DEVNET,
        payer,
        balanceAtomic: String(
          window.previewFunds?.atomic ?? previewFundingAtomic(mode),
        ),
        faucetAvailable: !previewMainnet(),
        channelRemainingAtomic: null,
      };
    },
    copyAddress: async (current: string) => {
      if (current !== payer) return false;
      await navigator.clipboard.writeText(payer);
      return true;
    },
    openFaucet: async () => false,
  };
}
