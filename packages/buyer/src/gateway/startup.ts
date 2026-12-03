import { unlink } from 'node:fs/promises';

import { LOCALHOST } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  writePrivateFile,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import {
  GATEWAY_DEFAULTS,
  GATEWAY_STARTUP_CODES,
  GATEWAY_STATE,
  GATEWAY_TIMING,
  type GatewayTiming,
} from './constants';
import { listenGateway } from './http';
import { BuyerGatewayStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeWhileRefused } from './upstream';

export { BuyerGatewayStartupError } from './startup-error';

export interface BuyerGatewayOptions {
  environment: HomeEnvironment;
  port?: number;
  upstreamPort?: number;
  timing?: Partial<GatewayTiming>;
}

const validPort = (value: unknown, allowEphemeral: boolean) =>
  Number.isSafeInteger(value) &&
  typeof value === 'number' &&
  value >= (allowEphemeral ? 0 : 1) &&
  value <= GATEWAY_DEFAULTS.maxPort;

function gatewaySettings(options: BuyerGatewayOptions) {
  const port = options.port ?? GATEWAY_DEFAULTS.port;
  const upstreamPort = options.upstreamPort ?? GATEWAY_DEFAULTS.upstreamPort;
  const timing: GatewayTiming = { ...GATEWAY_TIMING, ...options.timing };
  if (
    !validPort(port, true) ||
    !validPort(upstreamPort, false) ||
    !Object.values(timing).every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.OPTIONS);
  return { port, upstreamPort, timing };
}

async function guardedStep<T>(
  step: () => Promise<T>,
  code: (typeof GATEWAY_STARTUP_CODES)[keyof typeof GATEWAY_STARTUP_CODES],
) {
  try {
    return await step();
  } catch (error) {
    if (error instanceof BuyerGatewayStartupError) throw error;
    throw new BuyerGatewayStartupError(code);
  }
}

export class BuyerGatewayCloseError extends Error {
  constructor() {
    super(GATEWAY_STARTUP_CODES.STOP);
    this.name = 'BuyerGatewayCloseError';
  }
}

export async function startBuyerGateway(options: BuyerGatewayOptions) {
  const settings = gatewaySettings(options);
  const layout = buyerGatewayLayout(options.environment);
  await guardedStep(
    () => ensurePrivateDirectory(layout.root),
    GATEWAY_STARTUP_CODES.STATE,
  );
  const lock: ProcessLock = await guardedStep(
    () => acquireProcessLock(layout.lock),
    GATEWAY_STARTUP_CODES.RUNNING,
  );
  let listener: Awaited<ReturnType<typeof listenGateway>> | undefined;
  try {
    const probe = await probeWhileRefused(
      settings.upstreamPort,
      settings.timing,
    );
    if (probe !== PROBE_OUTCOMES.VERIFIED)
      throw new BuyerGatewayStartupError(
        probe === PROBE_OUTCOMES.UNVERIFIED
          ? GATEWAY_STARTUP_CODES.UPSTREAM_UNVERIFIED
          : GATEWAY_STARTUP_CODES.UPSTREAM_ABSENT,
      );
    listener = await guardedStep(
      () =>
        listenGateway({
          port: settings.port,
          timing: settings.timing,
          upstreamPort: settings.upstreamPort,
        }),
      GATEWAY_STARTUP_CODES.UNKNOWN,
    );
    const port = listener.port;
    await guardedStep(
      () =>
        writePrivateFile(
          layout.state,
          JSON.stringify({
            version: GATEWAY_STATE.version,
            pid: process.pid,
            port,
            upstreamPort: settings.upstreamPort,
          }),
          GATEWAY_STATE.maxBytes,
        ),
      GATEWAY_STARTUP_CODES.STATE,
    );
  } catch (error) {
    await listener?.close().catch(() => undefined);
    await lock.release().catch(() => undefined);
    throw error;
  }
  const running = listener;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${LOCALHOST}:${running.port}`,
    port: running.port,
    upstreamPort: settings.upstreamPort,
    force: running.force,
    close() {
      closing ??= (async () => {
        let failed = false;
        await running.close();
        await unlink(layout.state).catch(() => {
          failed = true;
        });
        await lock.release().catch(() => {
          failed = true;
        });
        if (failed) throw new BuyerGatewayCloseError();
      })();
      return closing;
    },
  };
}
export type BuyerGateway = Awaited<ReturnType<typeof startBuyerGateway>>;
