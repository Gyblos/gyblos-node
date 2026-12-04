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
  status(): RemoteAccessStatus;
  enable(input: Partial<TunnelStartInput>): Promise<RemoteAccessStatus>;
  disable(): Promise<RemoteAccessStatus>;
}
export function createRemoteAccessHandler(
  owner: Owner,
  tunnel: TunnelActions,
  copy: (value: string) => void,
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
        return structuredClone(tunnel.status());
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
        return structuredClone(tunnel.status());
      }
      const url = tunnel.status().url;
      if (url) copy(url + ROUTES.agentBase);
      return structuredClone(tunnel.status());
    },
  };
}
