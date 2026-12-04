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
import { ManagedTunnel, type TunnelStartInput } from './tunnel-managed';
import { DESKTOP_X402 } from './x402/constants';

type WindowOwner = {
  webContents: { mainFrame: unknown; isDestroyed(): boolean };
};
export function registerDesktopGateway(
  window: WindowOwner,
  directory: string,
  home: string,
) {
  const managed = new ManagedGateway<TunnelStartInput>(
    (profile, input) =>
      utilityProcess.fork(
        join(directory, DESKTOP_X402.SERVICE_FILE),
        input
          ? tunnelWorkerArguments(input)
          : [GATEWAY_TUNNEL_SIDECAR.MODE, ''],
        {
          cwd: profile,
          stdio: 'ignore',
          env: tunnelWorkerEnvironment(profile, input ?? { publicUrl: '' }),
        },
      ),
    () => undefined,
    REMOTE_ACCESS.START_MS,
    GATEWAY_MANAGED.STOP_MS,
  );
  const tunnel = new ManagedTunnel(managed, remoteAccessStore(home), home);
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
