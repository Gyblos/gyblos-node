import type { DesktopChannelList } from '../channels-model';
import { CHANNEL_LIST_PHASES, type ChannelListPhase } from './constants';

interface Sender {
  sender: unknown;
  senderFrame: unknown;
}
interface ChannelListPorts {
  accepts(event: Sender): boolean;
  list(): Promise<DesktopChannelList>;
  failed(phase: ChannelListPhase): void;
}
export function channelListHandlers(ports: ChannelListPorts) {
  return {
    async list(event: Sender, args: readonly unknown[]) {
      if (!ports.accepts(event) || args.length) return null;
      try {
        return await ports.list();
      } catch {
        ports.failed(CHANNEL_LIST_PHASES.LIST);
        return null;
      }
    },
  };
}
