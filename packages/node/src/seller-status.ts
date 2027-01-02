// Reads back the failure a previous seller start left in status.json; startSeller carries it while it starts.
import { ROLE_FILES } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { loadJson, saveJson } from '@gyblos/runtime';

import { SELLER_DAEMON_STATES, type SellerTransportMode } from './constants';
import { startupErrorCode, type StartupErrorCode } from './errors';
import { rolePath } from './roles';

const FAILURE_FIELD = /^[A-Za-z0-9_-]{1,64}$/;
const failureField = (value: unknown) =>
  typeof value === 'string' && FAILURE_FIELD.test(value) ? value : undefined;

// The failure the previous start left in status.json, so a seller restarting in a loop still shows why: its
// own failed status, or the failure a start that was killed before finishing was still carrying.
export async function previousFailure(path: string) {
  const previous = await loadJson<Record<string, unknown>>(path).catch(
    () => undefined,
  );
  const failure =
    previous?.status === SELLER_DAEMON_STATES.FAILED
      ? previous
      : previous?.status === SELLER_DAEMON_STATES.STARTING
        ? previous.lastFailure
        : undefined;
  if (typeof failure !== 'object' || failure === null) return undefined;
  const { code, phase } = failure as Record<string, unknown>;
  return { code: failureField(code), phase: failureField(phase) };
}

interface ReadySeller {
  nodeId: string;
  relayOnly: boolean;
  offers: readonly {
    index: number;
    modelId: string;
    engine: string;
    maxConcurrentRequests?: number;
    listed: boolean;
  }[];
  maxConcurrentRequests: number | undefined;
  offerTicket?: string;
  transportMode?: SellerTransportMode;
  configuredTransportMode?: SellerTransportMode;
  publication?: { lastError: string | null };
}

export function openSellerStatus() {
  const path = rolePath(P2P_ROLES.SELLER, ROLE_FILES.status);
  let phase: string | undefined;
  let lastFailure: Awaited<ReturnType<typeof previousFailure>>;
  const runId = () => process.env.GYBLOS_P2P_RUN_ID;
  return {
    async readPreviousFailure() {
      lastFailure = await previousFailure(path);
    },
    stage(next: string) {
      phase = next;
      return saveJson(path, {
        status: SELLER_DAEMON_STATES.STARTING,
        phase,
        lastFailure,
        runId: runId(),
      });
    },
    waiting(code: StartupErrorCode | undefined) {
      return saveJson(path, {
        status: SELLER_DAEMON_STATES.WAITING,
        phase,
        code,
        runId: runId(),
      });
    },
    ready(seller: ReadySeller) {
      return saveJson(path, {
        status: SELLER_DAEMON_STATES.READY,
        runId: runId(),
        role: P2P_ROLES.SELLER,
        ...seller,
      });
    },
    async failed(error: unknown, failedPhase = phase) {
      if (failedPhase === undefined) return;
      await saveJson(path, {
        status: SELLER_DAEMON_STATES.FAILED,
        phase: failedPhase,
        code: startupErrorCode(error),
        runId: runId(),
      }).catch(() => {});
    },
  };
}
export type SellerStatusFile = ReturnType<typeof openSellerStatus>;
