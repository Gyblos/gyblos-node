// Owns a buyer sidecar lifetime. Credentials cross only its private parent port, never stdout.
import type { BuyerChannelClose } from '@gyblos/node/buyer-channels';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { startupErrorCode } from '@gyblos/node/errors';
import {
  BUYER_SIDECAR,
  channelCloseFailure,
  isBuyerSessionConfigFailure,
} from '@gyblos/protocol/buyer-api';
import {
  PaymentSessionError,
  settledAmounts,
} from '@gyblos/protocol/payment-session';

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown;
  postMessage(message: unknown): void;
}
interface Host {
  url: string;
  pauseWhenIdle?(): boolean;
  closeChannel?(
    nodeId: string,
    signal: AbortSignal,
  ): Promise<BuyerChannelClose>;
  close(): Promise<void>;
}
const NODE_ID = /^[0-9a-f]{64}$/;
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
function closeRequest(data: unknown) {
  return data &&
    typeof data === 'object' &&
    'kind' in data &&
    data.kind === BUYER_SIDECAR.CLOSE_CHANNEL &&
    'id' in data &&
    typeof data.id === 'string' &&
    REQUEST_ID.test(data.id) &&
    'nodeId' in data &&
    typeof data.nodeId === 'string' &&
    NODE_ID.test(data.nodeId)
    ? { id: data.id, nodeId: data.nodeId }
    : null;
}
async function closeChannel(
  port: ParentPort,
  host: Host | undefined,
  request: { id: string; nodeId: string },
  lifetime: AbortController,
) {
  const reply = { kind: BUYER_SIDECAR.CHANNEL_CLOSED, id: request.id };
  const send = (message: object) => {
    try {
      port.postMessage({ ...reply, ...message });
    } catch {
      lifetime.abort();
    }
  };
  try {
    if (!host?.closeChannel) throw new Error();
    const closed = await host.closeChannel(request.nodeId, lifetime.signal);
    send({
      channelId: closed.channelId,
      settlement: closed.settlement ? settledAmounts(closed.settlement) : null,
    });
  } catch (error) {
    send({
      code: channelCloseFailure(
        error instanceof PaymentSessionError ? error.code : undefined,
      ),
    });
  }
}
function payerKey(data: unknown) {
  return data &&
    typeof data === 'object' &&
    'kind' in data &&
    data.kind === BUYER_SIDECAR.PAYER &&
    'key' in data
    ? { key: data.key }
    : null;
}
function refusalKind(error: unknown) {
  const reason =
    error instanceof Error && 'reason' in error ? error.reason : undefined;
  if (isBuyerSessionConfigFailure(reason)) return reason;
  return startupErrorCode(error) === NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE
    ? BUYER_SIDECAR.HOME_IN_USE
    : BUYER_SIDECAR.ERROR;
}
export async function runBuyerSidecar(
  port: ParentPort,
  start: () => Promise<Host>,
  token: () => Promise<string>,
  exit: (code: number) => void,
  payer?: (key: unknown) => Promise<void>,
  refused?: (error: unknown) => Promise<void>,
) {
  let stopping = false;
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  let host: Host | undefined;
  let closing = 0;
  const lifetime = new AbortController();
  port.on('message', (event) => {
    const delivered = payerKey(event.data);
    if (delivered) {
      if (payer) void payer(delivered.key);
      return;
    }
    const close = closeRequest(event.data);
    if (close) {
      closing++;
      void closeChannel(port, host, close, lifetime).finally(() => {
        closing--;
      });
      return;
    }
    if (event.data === BUYER_SIDECAR.STOP_IF_IDLE) {
      const idle = !closing && host?.pauseWhenIdle?.();
      port.postMessage({
        kind: idle ? BUYER_SIDECAR.IDLE : BUYER_SIDECAR.BUSY,
      });
      return;
    }
    if (event.data !== BUYER_SIDECAR.STOP) return;
    stopping = true;
    lifetime.abort();
    stop();
  });
  let code = 0;
  try {
    host = await start();
    if (!stopping) {
      const bearer = await token();
      if (!stopping)
        port.postMessage({
          kind: BUYER_SIDECAR.READY,
          url: host.url,
          token: bearer,
        });
    }
    await stopped;
  } catch (error) {
    code = 1;
    await refused?.(error).catch(() => {});
    try {
      port.postMessage({ kind: refusalKind(error) });
    } catch {
      /* Parent already exited. */
    }
  } finally {
    try {
      await host?.close();
    } catch {
      code = 1;
    }
    exit(code);
  }
}
export async function runBuyerRecovery(
  port: ParentPort,
  recover: (key: unknown) => Promise<unknown>,
  exit: (code: number) => void,
) {
  let code = 1;
  try {
    const key = await new Promise<unknown>((resolve) => {
      port.on('message', (event) => {
        const delivered = payerKey(event.data);
        if (delivered) resolve(delivered.key);
      });
    });
    port.postMessage({
      kind: BUYER_SIDECAR.RECOVERED,
      result: await recover(key),
    });
    code = 0;
  } catch {
    port.postMessage({ kind: BUYER_SIDECAR.ERROR });
  } finally {
    exit(code);
  }
}
