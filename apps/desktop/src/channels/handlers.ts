import {
  controlAtomic,
  controlFail,
} from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  CHANNEL_CLOSE_OUTCOME,
  type DesktopChannelClose,
  type DesktopChannelList,
} from '../channels-model';
import { SELLER_NODE_ID_PATTERN } from '../constants';
import {
  CHANNEL_CLOSE_PHASES,
  CHANNEL_LIST_PHASES,
  type ChannelClosePhase,
  type ChannelListPhase,
} from './constants';

interface Sender {
  sender: unknown;
  senderFrame: unknown;
}
interface ChannelListPorts {
  accepts(event: Sender): boolean;
  list(shown?: string | null): Promise<DesktopChannelList>;
  failed(phase: ChannelListPhase): void;
}
function shownBalance(args: readonly unknown[]) {
  const [shown] = args;
  if (args.length > 1) return controlFail();
  return shown === undefined || shown === null ? shown : controlAtomic(shown);
}
export function channelListHandlers(ports: ChannelListPorts) {
  return {
    async list(event: Sender, args: readonly unknown[]) {
      if (!ports.accepts(event)) return null;
      try {
        return await ports.list(shownBalance(args));
      } catch {
        ports.failed(CHANNEL_LIST_PHASES.LIST);
        return null;
      }
    },
  };
}
interface ChannelClosePorts {
  accepts(event: Sender): boolean;
  close(nodeId: string): Promise<DesktopChannelClose>;
  retry(nodeId: string): Promise<boolean>;
  failed(phase: ChannelClosePhase): void;
}
function nodeIdArgument(args: readonly unknown[]) {
  const [nodeId] = args;
  return args.length === 1 &&
    typeof nodeId === 'string' &&
    SELLER_NODE_ID_PATTERN.test(nodeId)
    ? nodeId
    : null;
}
export function channelCloseHandlers(ports: ChannelClosePorts) {
  return {
    async close(
      event: Sender,
      args: readonly unknown[],
    ): Promise<DesktopChannelClose | null> {
      const nodeId = nodeIdArgument(args);
      if (!ports.accepts(event) || !nodeId) return null;
      try {
        return await ports.close(nodeId);
      } catch {
        ports.failed(CHANNEL_CLOSE_PHASES.CLOSE);
        return {
          outcome: CHANNEL_CLOSE_OUTCOME.FAILED,
          code: SESSION_CODES.UNAVAILABLE,
        };
      }
    },
    async retry(event: Sender, args: readonly unknown[]) {
      const nodeId = nodeIdArgument(args);
      if (!ports.accepts(event) || !nodeId) return false;
      try {
        return await ports.retry(nodeId);
      } catch {
        ports.failed(CHANNEL_CLOSE_PHASES.RETRY);
        return false;
      }
    },
  };
}
