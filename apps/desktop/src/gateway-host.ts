import { join } from 'node:path';

import { clipboard, ipcMain, utilityProcess } from 'electron';

import { GATEWAY_TUNNEL_SIDECAR } from '@gyblos/protocol/buyer-api';

import { GATEWAY_MANAGED, ManagedGateway } from './gateway-managed';
import { createRemoteAccessHandler } from './remote-access-handlers';
import {
  tunnelWorkerArguments,
  tunnelWorkerEnvironment,
} from './remote-access-launch';
import { REMOTE_ACCESS } from './remote-access-model';
import { remoteAccessStore } from './remote-access-storage';
import {
  ManagedTunnel,
  parseTunnelReadyState,
  type TunnelStartInput,
} from './tunnel-managed';
import { DESKTOP_X402 } from './x402/constants';

type WindowOwner = {
  webContents: { mainFrame: unknown; isDestroyed(): boolean };
};
export function registerDesktopGateway(
  window: WindowOwner,
  directory: string,
  home: string,
) {
  let observe: ((ready: boolean) => void) | undefined;
  const managed = new ManagedGateway<TunnelStartInput>(
    (profile, input) => {
      if (!input) throw new Error('Missing tunnel configuration');
      return utilityProcess.fork(
        join(directory, DESKTOP_X402.SERVICE_FILE),
        tunnelWorkerArguments(input),
        {
          cwd: profile,
          stdio: 'ignore',
          env: tunnelWorkerEnvironment(profile, input),
        },
      );
    },
    () => undefined,
    REMOTE_ACCESS.START_MS,
    GATEWAY_MANAGED.STOP_MS,
    (message) => {
      const ready = parseTunnelReadyState(message);
      if (ready === undefined) return false;
      observe?.(ready);
      return true;
    },
  );
  const tunnel = new ManagedTunnel(managed, remoteAccessStore(home), home);
  observe = (ready) => tunnel.connectorReadiness(ready);
  const owner = {
    contents: window.webContents,
    mainFrame: () => window.webContents.mainFrame,
    destroyed: () => window.webContents.isDestroyed(),
  };
  const handler = createRemoteAccessHandler(owner, tunnel, (value) => {
    void clipboard.writeText(value);
  });
  ipcMain.handle(REMOTE_ACCESS.CHANNEL, (event, ...args: unknown[]) =>
    handler.run({ sender: event.sender, senderFrame: event.senderFrame }, args),
  );
  return {
    tunnel,
    async close() {
      ipcMain.removeHandler(REMOTE_ACCESS.CHANNEL);
      await tunnel.close();
    },
  };
}
