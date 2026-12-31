// Authorizes fixed status/retry IPC operations for the current main frame only.
import { LOCAL_NODE_STATE, type LocalNodeState } from './node-status';
import type { FrameSender, WindowOwner } from './window-owner';

interface NodeSession {
  summary(): LocalNodeState;
  start(): void;
}
export function createNodeHandlers(
  session: NodeSession | null,
  window: WindowOwner,
) {
  const accepts = (event: FrameSender, args: readonly unknown[]) =>
    session !== null &&
    !window.destroyed() &&
    args.length === 0 &&
    event.sender === window.contents &&
    event.senderFrame === window.mainFrame();
  return {
    summary: (event: FrameSender, args: readonly unknown[]): LocalNodeState =>
      accepts(event, args) && session
        ? session.summary()
        : LOCAL_NODE_STATE.ERROR,
    retry: (event: FrameSender, args: readonly unknown[]): LocalNodeState => {
      if (!accepts(event, args) || !session) return LOCAL_NODE_STATE.ERROR;
      session.start();
      return session.summary();
    },
  };
}
