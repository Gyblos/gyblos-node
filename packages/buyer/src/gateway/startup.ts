import { unlink } from 'node:fs/promises';

import { LOCALHOST } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import {
  gatewayDiagnostics,
  type GatewayDiagnosticOptions,
} from '../gateway-diagnostics';
import { gatewayKeyEvidence } from '../gateway-evidence';
import { gatewayStateFile } from '../gateway-state';
import {
  GATEWAY_ADDRESS_MODES,
  GATEWAY_DEFAULTS,
  GATEWAY_DIAGNOSTICS,
  GATEWAY_STARTUP_CODES,
  GATEWAY_TIMING,
  type GatewayAddressMode,
  type GatewayTiming,
} from './constants';
import { listenGateway } from './http';
import { BuyerGatewayStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeWhileRefused } from './upstream';

export { BuyerGatewayStartupError } from './startup-error';

export interface BuyerGatewayOptions extends GatewayDiagnosticOptions {
  environment: HomeEnvironment;
  port?: number;
  upstreamPort?: number;
  timing?: Partial<GatewayTiming>;
  addressMode?: GatewayAddressMode;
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
    (options.addressMode !== undefined &&
      !Object.values(GATEWAY_ADDRESS_MODES).includes(options.addressMode)) ||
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

async function requireBuyer(settings: ReturnType<typeof gatewaySettings>) {
  const probe = await probeWhileRefused(settings.upstreamPort, settings.timing);
  if (probe !== PROBE_OUTCOMES.VERIFIED)
    throw new BuyerGatewayStartupError(
      probe === PROBE_OUTCOMES.UNVERIFIED
        ? GATEWAY_STARTUP_CODES.UPSTREAM_UNVERIFIED
        : GATEWAY_STARTUP_CODES.UPSTREAM_ABSENT,
    );
}

export async function startBuyerGateway(options: BuyerGatewayOptions) {
  const diagnostics = gatewayDiagnostics(options);
  try {
    return await start(options, diagnostics);
  } catch (error) {
    diagnostics.lifecycle(
      error instanceof BuyerGatewayStartupError
        ? error.code
        : GATEWAY_STARTUP_CODES.UNKNOWN,
    );
    throw error;
  }
}

async function lockHome(
  layout: ReturnType<typeof buyerGatewayLayout>,
): Promise<ProcessLock> {
  await guardedStep(
    () => ensurePrivateDirectory(layout.root),
    GATEWAY_STARTUP_CODES.STATE,
  );
  return guardedStep(
    () => acquireProcessLock(layout.lock),
    GATEWAY_STARTUP_CODES.RUNNING,
  );
}

function keyEvidenceState(
  layout: ReturnType<typeof buyerGatewayLayout>,
  upstreamPort: number,
  writeFailed: () => void,
) {
  const evidence = gatewayKeyEvidence();
  const state = gatewayStateFile(
    layout.state,
    upstreamPort,
    evidence.snapshot,
    writeFailed,
  );
  return { evidence, state };
}

async function stopFailedStartup(
  state: ReturnType<typeof keyEvidenceState>['state'],
  listener: Awaited<ReturnType<typeof listenGateway>> | undefined,
  lock: ProcessLock,
  diagnostics: ReturnType<typeof gatewayDiagnostics>,
) {
  await state.stop();
  await listener
    ?.close()
    .catch(() => diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.closeFailed));
  await lock
    .release()
    .catch(() =>
      diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.releaseFailed),
    );
}

async function start(
  options: BuyerGatewayOptions,
  diagnostics: ReturnType<typeof gatewayDiagnostics>,
) {
  const settings = gatewaySettings(options);
  const layout = buyerGatewayLayout(options.environment);
  const { evidence, state } = keyEvidenceState(
    layout,
    settings.upstreamPort,
    () => diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.writeFailed),
  );
  const lock = await lockHome(layout);
  let listener: Awaited<ReturnType<typeof listenGateway>> | undefined;

  try {
    await requireBuyer(settings);
    listener = await guardedStep(
      () =>
        listenGateway({
          port: settings.port,
          diagnostics,
          addressMode: options.addressMode ?? GATEWAY_ADDRESS_MODES.FORWARDED,
          unidentified: () => {
            if (state.unidentified())
              diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.unidentified);
          },
          verified: state.verified,
          activity: state.activity,
          evidence,
          timing: settings.timing,
          upstreamPort: settings.upstreamPort,
        }),
      GATEWAY_STARTUP_CODES.UNKNOWN,
    );
    const port = listener.port;
    await guardedStep(() => state.start(port), GATEWAY_STARTUP_CODES.STATE);
  } catch (error) {
    await stopFailedStartup(state, listener, lock, diagnostics);
    throw error;
  }
  diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.started);
  const running = listener;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${LOCALHOST}:${running.port}`,
    port: running.port,
    upstreamPort: settings.upstreamPort,
    drain: running.drain,
    listenerDescriptor: running.listenerDescriptor,
    force() {
      diagnostics.lifecycle(GATEWAY_DIAGNOSTICS.codes.forced);
      running.force();
    },
    close() {
      closing ??= (async () => {
        let failed = false;
        await running.close();
        await state.stop();
        await unlink(layout.state).catch(() => {
          failed = true;
        });
        await lock.release().catch(() => {
          failed = true;
        });
        diagnostics.lifecycle(
          failed
            ? GATEWAY_STARTUP_CODES.STOP
            : GATEWAY_DIAGNOSTICS.codes.stopped,
        );
        if (failed) throw new BuyerGatewayCloseError();
      })();
      return closing;
    },
  };
}
export type BuyerGateway = Awaited<ReturnType<typeof startBuyerGateway>>;
