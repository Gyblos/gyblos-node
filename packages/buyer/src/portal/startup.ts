import { unlink } from 'node:fs/promises';

import { LOCALHOST } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerPortalLayout } from '@gyblos/config/home-portal';
import {
  acquireProcessLock,
  ensurePrivateDirectory,
  type ProcessLock,
} from '@gyblos/runtime/private-file';

import {
  portalDiagnostics,
  type PortalDiagnosticOptions,
} from '../portal-diagnostics';
import { portalKeyEvidence } from '../portal-evidence';
import { portalStateFile } from '../portal-state';
import {
  PORTAL_ADDRESS_MODES,
  PORTAL_DEFAULTS,
  PORTAL_DIAGNOSTICS,
  PORTAL_STARTUP_CODES,
  PORTAL_TIMING,
  type PortalAddressMode,
  type PortalTiming,
} from './constants';
import { listenPortal } from './http';
import { BuyerPortalStartupError } from './startup-error';
import { PROBE_OUTCOMES, probeWhileRefused } from './upstream';

export { BuyerPortalStartupError } from './startup-error';

export interface BuyerPortalOptions extends PortalDiagnosticOptions {
  environment: HomeEnvironment;
  port?: number;
  upstreamPort?: number;
  timing?: Partial<PortalTiming>;
  addressMode?: PortalAddressMode;
}

const validPort = (value: unknown, allowEphemeral: boolean) =>
  Number.isSafeInteger(value) &&
  typeof value === 'number' &&
  value >= (allowEphemeral ? 0 : 1) &&
  value <= PORTAL_DEFAULTS.maxPort;

function portalSettings(options: BuyerPortalOptions) {
  const port = options.port ?? PORTAL_DEFAULTS.port;
  const upstreamPort = options.upstreamPort ?? PORTAL_DEFAULTS.upstreamPort;
  const timing: PortalTiming = { ...PORTAL_TIMING, ...options.timing };
  if (
    (options.addressMode !== undefined &&
      !Object.values(PORTAL_ADDRESS_MODES).includes(options.addressMode)) ||
    !validPort(port, true) ||
    !validPort(upstreamPort, false) ||
    !Object.values(timing).every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new BuyerPortalStartupError(PORTAL_STARTUP_CODES.OPTIONS);
  return { port, upstreamPort, timing };
}

async function guardedStep<T>(
  step: () => Promise<T>,
  code: (typeof PORTAL_STARTUP_CODES)[keyof typeof PORTAL_STARTUP_CODES],
) {
  try {
    return await step();
  } catch (error) {
    if (error instanceof BuyerPortalStartupError) throw error;
    throw new BuyerPortalStartupError(code);
  }
}

export class BuyerPortalCloseError extends Error {
  constructor() {
    super(PORTAL_STARTUP_CODES.STOP);
    this.name = 'BuyerPortalCloseError';
  }
}

async function requireBuyer(settings: ReturnType<typeof portalSettings>) {
  const probe = await probeWhileRefused(settings.upstreamPort, settings.timing);
  if (probe !== PROBE_OUTCOMES.VERIFIED)
    throw new BuyerPortalStartupError(
      probe === PROBE_OUTCOMES.UNVERIFIED
        ? PORTAL_STARTUP_CODES.UPSTREAM_UNVERIFIED
        : PORTAL_STARTUP_CODES.UPSTREAM_ABSENT,
    );
}

export async function startBuyerPortal(options: BuyerPortalOptions) {
  const diagnostics = portalDiagnostics(options);
  try {
    return await start(options, diagnostics);
  } catch (error) {
    diagnostics.lifecycle(
      error instanceof BuyerPortalStartupError
        ? error.code
        : PORTAL_STARTUP_CODES.UNKNOWN,
    );
    throw error;
  }
}

async function lockHome(
  layout: ReturnType<typeof buyerPortalLayout>,
): Promise<ProcessLock> {
  await guardedStep(
    () => ensurePrivateDirectory(layout.root),
    PORTAL_STARTUP_CODES.STATE,
  );
  return guardedStep(
    () => acquireProcessLock(layout.lock),
    PORTAL_STARTUP_CODES.RUNNING,
  );
}

function keyEvidenceState(
  layout: ReturnType<typeof buyerPortalLayout>,
  upstreamPort: number,
  writeFailed: () => void,
) {
  const evidence = portalKeyEvidence();
  const state = portalStateFile(
    layout.state,
    upstreamPort,
    evidence.snapshot,
    writeFailed,
  );
  return { evidence, state };
}

async function stopFailedStartup(
  state: ReturnType<typeof keyEvidenceState>['state'],
  listener: Awaited<ReturnType<typeof listenPortal>> | undefined,
  lock: ProcessLock,
  diagnostics: ReturnType<typeof portalDiagnostics>,
) {
  await state.stop();
  await listener
    ?.close()
    .catch(() => diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.closeFailed));
  await lock
    .release()
    .catch(() => diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.releaseFailed));
}

async function start(
  options: BuyerPortalOptions,
  diagnostics: ReturnType<typeof portalDiagnostics>,
) {
  const settings = portalSettings(options);
  const layout = buyerPortalLayout(options.environment);
  const { evidence, state } = keyEvidenceState(
    layout,
    settings.upstreamPort,
    () => diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.writeFailed),
  );
  const lock = await lockHome(layout);
  let listener: Awaited<ReturnType<typeof listenPortal>> | undefined;

  try {
    await requireBuyer(settings);
    listener = await guardedStep(
      () =>
        listenPortal({
          port: settings.port,
          diagnostics,
          addressMode: options.addressMode ?? PORTAL_ADDRESS_MODES.FORWARDED,
          unidentified: () => {
            if (state.unidentified())
              diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.unidentified);
          },
          verified: state.verified,
          activity: state.activity,
          evidence,
          timing: settings.timing,
          upstreamPort: settings.upstreamPort,
        }),
      PORTAL_STARTUP_CODES.UNKNOWN,
    );
    const port = listener.port;
    await guardedStep(() => state.start(port), PORTAL_STARTUP_CODES.STATE);
  } catch (error) {
    await stopFailedStartup(state, listener, lock, diagnostics);
    throw error;
  }
  diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.started);
  const running = listener;
  let closing: Promise<void> | undefined;
  return {
    url: `http://${LOCALHOST}:${running.port}`,
    port: running.port,
    upstreamPort: settings.upstreamPort,
    drain: running.drain,
    listenerDescriptor: running.listenerDescriptor,
    force() {
      diagnostics.lifecycle(PORTAL_DIAGNOSTICS.codes.forced);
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
          failed ? PORTAL_STARTUP_CODES.STOP : PORTAL_DIAGNOSTICS.codes.stopped,
        );
        if (failed) throw new BuyerPortalCloseError();
      })();
      return closing;
    },
  };
}
export type BuyerPortal = Awaited<ReturnType<typeof startBuyerPortal>>;
