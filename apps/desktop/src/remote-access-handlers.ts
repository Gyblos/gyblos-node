import { ROUTES } from '@gyblos/config';

import {
  parseRemoteAccessRequest,
  REMOTE_ACCESS_ACTION,
  type RemoteAccessStatus,
} from './remote-access-model';
import type { TunnelStartInput } from './tunnel-managed';

type Owner = { contents: unknown; mainFrame(): unknown; destroyed(): boolean };
type Sender = { sender: unknown; senderFrame: unknown };
interface TunnelActions {
  status(): Promise<RemoteAccessStatus>;
  enable(input: Partial<TunnelStartInput>): Promise<RemoteAccessStatus>;
  disable(): Promise<RemoteAccessStatus>;
}
export function createRemoteAccessHandler(
  owner: Owner,
  tunnel: TunnelActions,
  copy: (value: string) => void,
  openGuide: () => void | Promise<void>,
) {
  function request(event: Sender, args: readonly unknown[]) {
    if (
      owner.destroyed() ||
      event.sender !== owner.contents ||
      event.senderFrame !== owner.mainFrame() ||
      args.length !== 1
    )
      throw new Error('Invalid remote access request');
    return parseRemoteAccessRequest(args[0]);
  }
  return {
    async run(event: Sender, args: readonly unknown[]) {
      const input = request(event, args);
      if (input.action === REMOTE_ACCESS_ACTION.STATUS)
        return structuredClone(await tunnel.status());
      if (input.action === REMOTE_ACCESS_ACTION.DISABLE)
        return structuredClone(await tunnel.disable());
      if (
        input.action === REMOTE_ACCESS_ACTION.ENABLE ||
        input.action === REMOTE_ACCESS_ACTION.RETRY
      ) {
        void tunnel.enable({
          ...(input.publicUrl !== undefined
            ? { publicUrl: input.publicUrl }
            : {}),
          ...(input.token !== undefined ? { token: input.token } : {}),
        });
        return structuredClone(await tunnel.status());
      }
      if (input.action === REMOTE_ACCESS_ACTION.OPEN_GUIDE) {
        await openGuide();
        return structuredClone(await tunnel.status());
      }
      const status = await tunnel.status();
      if (status.url) copy(status.url + ROUTES.agentBase);
      return structuredClone(status);
    },
  };
}
