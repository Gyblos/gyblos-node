import {
  controlAtomic,
  controlFail,
  controlObject,
} from '@gyblos/protocol/control-validation';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  CHANNEL_CLOSE_OUTCOME,
  CHANNEL_SCAN,
  type ChannelRead,
  type DesktopChannelClose,
  type DesktopChannelList,
} from '../channels-model';
import { SELLER_NODE_ID_PATTERN } from '../constants';
import type { FrameSender } from '../window-owner';
import {
  CHANNEL_CLOSE_PHASES,
  CHANNEL_LIST_PHASES,
  type ChannelClosePhase,
  type ChannelListPhase,
} from './constants';

interface ChannelListPorts {
  accepts(event: FrameSender): boolean;
  list(read: ChannelRead): Promise<DesktopChannelList>;
  failed(phase: ChannelListPhase): void;
}
function channelRead(args: readonly unknown[]): ChannelRead {
  if (args.length > 1) return controlFail();
  if (args[0] === undefined) return { scan: CHANNEL_SCAN.REUSE, shown: null };
  const read = controlObject(args[0], ['scan', 'shown']);
  const scan = Object.values(CHANNEL_SCAN).find((item) => item === read.scan);
  if (!scan) return controlFail();
  return {
    scan,
    shown: read.shown === null ? null : controlAtomic(read.shown),
  };
}
export function channelListHandlers(ports: ChannelListPorts) {
  return {
    async list(event: FrameSender, args: readonly unknown[]) {
      if (!ports.accepts(event)) return null;
      try {
        return await ports.list(channelRead(args));
      } catch {
        ports.failed(CHANNEL_LIST_PHASES.LIST);
        return null;
      }
    },
  };
}
interface ChannelClosePorts {
  accepts(event: FrameSender): boolean;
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
      event: FrameSender,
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
    async retry(event: FrameSender, args: readonly unknown[]) {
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
