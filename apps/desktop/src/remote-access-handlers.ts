import {
  parseRemoteAccessState,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessStateName,
  type RemoteAccessStatus,
} from './remote-access-model';

export interface SharingSupervision {
  enable(): void;
  disable(): void;
  retry(): void;
  close(): void | Promise<void>;
  status(): {
    state: RemoteAccessStateName;
    url: string | null;
    inFlight: number | null;
    ready: boolean;
    draining: boolean;
  };
}
export function missingRemoteSupervision(): SharingSupervision {
  const status = () => ({
    state: REMOTE_ACCESS_STATE.BINARY_MISSING,
    url: null,
    inFlight: null,
    ready: false,
    draining: false,
  });
  return {
    enable() {},
    disable() {},
    retry() {},
    close() {},
    status,
  };
}
type Owner = { contents: unknown; mainFrame(): unknown; destroyed(): boolean };
type Sender = { sender: unknown; senderFrame: unknown };
export function createRemoteAccessHandlers(options: {
  supervision: SharingSupervision;
  owner: Owner;
  copy: (value: string) => void;
}) {
  const { supervision, owner, copy } = options;
  let closed = false;
  function compute(): RemoteAccessStatus {
    return parseRemoteAccessState(supervision.status());
  }
  function request(event: Sender, args: readonly unknown[]) {
    if (
      closed ||
      owner.destroyed() ||
      event.sender !== owner.contents ||
      event.senderFrame !== owner.mainFrame() ||
      args.length !== 1 ||
      !args[0] ||
      typeof args[0] !== 'object' ||
      Array.isArray(args[0])
    )
      throw new Error('Unsupported remote access request');
    return Object.fromEntries(Object.entries(args[0]));
  }
  return {
    async close() {
      closed = true;
      await supervision.close();
    },
    async run(
      event: Sender,
      args: readonly unknown[],
    ): Promise<RemoteAccessStatus> {
      const input = request(event, args);
      const action = Object.values(REMOTE_ACCESS_ACTION).find(
        (name) => name === input.action,
      );
      if (!action || Object.keys(input).length !== 1)
        throw new Error('Unsupported remote access request');
      const before = compute();
      if (before.state !== REMOTE_ACCESS_STATE.BINARY_MISSING) {
        if (
          action === REMOTE_ACCESS_ACTION.ENABLE &&
          before.state === REMOTE_ACCESS_STATE.OFF
        )
          supervision.enable();
        if (
          action === REMOTE_ACCESS_ACTION.RETRY &&
          before.state === REMOTE_ACCESS_STATE.ERROR
        )
          supervision.retry();
        if (
          action === REMOTE_ACCESS_ACTION.DISABLE &&
          before.state !== REMOTE_ACCESS_STATE.OFF
        )
          supervision.disable();
        if (
          action === REMOTE_ACCESS_ACTION.COPY_URL &&
          before.state === REMOTE_ACCESS_STATE.ONLINE &&
          before.url
        )
          copy(before.url);
      }
      return structuredClone(compute());
    },
  };
}
