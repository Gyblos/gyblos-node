import { useEffect, useState, type ComponentType } from 'react';

import { BuyerWelcome, WorkspaceStatus } from './ui/BuyerWelcome';
import { DesktopNetworkProvider } from './ui/DesktopNetworkState';
import { DesktopWalletProvider } from './ui/WalletState';

function Workspace() {
  const [App, setApp] = useState<ComponentType | null>();
  useEffect(() => {
    let active = true;
    void import('./desktop-app').then(
      ({ DesktopApp }) => {
        if (active) setApp(() => DesktopApp);
      },
      () => {
        if (active) setApp(null);
      },
    );
    return () => {
      active = false;
    };
  }, []);
  if (!App) return <WorkspaceStatus failed={App === null} />;
  return (
    <DesktopWalletProvider>
      <DesktopNetworkProvider>
        <App />
      </DesktopNetworkProvider>
    </DesktopWalletProvider>
  );
}

export function BuyerView() {
  return (
    <BuyerWelcome>
      <Workspace />
    </BuyerWelcome>
  );
}
