import { lazy, Suspense } from 'react';

import { BuyerWelcome } from './ui/BuyerWelcome';
import { DesktopNetworkProvider } from './ui/DesktopNetworkState';
import { DesktopWalletProvider } from './ui/WalletState';

const DesktopApp = lazy(async () => ({
  default: (await import('./desktop-app')).DesktopApp,
}));

export function BuyerView() {
  return (
    <BuyerWelcome>
      <Suspense fallback={null}>
        <DesktopWalletProvider>
          <DesktopNetworkProvider>
            <DesktopApp />
          </DesktopNetworkProvider>
        </DesktopWalletProvider>
      </Suspense>
    </BuyerWelcome>
  );
}
