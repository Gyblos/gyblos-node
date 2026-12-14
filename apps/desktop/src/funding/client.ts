import { HTTP_STATUS } from '@gyblos/config';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import {
  BUYER_API,
  parsePaidChannelEligibility,
  type BuyerApiPolicy,
  type BuyerSellerChoice,
  type PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_LEVELS,
  type DiagnosticLevel,
} from '@gyblos/runtime/constants';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import { readJson } from '../x402-http';
import { CHANNEL_INSPECT_DIAGNOSTICS } from './model';

const CODES = CHANNEL_INSPECT_DIAGNOSTICS.codes;
const PHASES = CHANNEL_INSPECT_DIAGNOSTICS.phases;
type ChannelInspectCode = (typeof CODES)[keyof typeof CODES];
type ChannelInspectPhase = (typeof PHASES)[keyof typeof PHASES];
type ChannelInspectReport = (
  phase: ChannelInspectPhase,
  code: ChannelInspectCode,
) => void;
const LEVELS: Record<ChannelInspectCode, DiagnosticLevel> = {
  [CODES.NO_CONNECTION]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.STALE_CONNECTION]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.TIMEOUT]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.REQUEST_FAILED]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.POLICY_CHANGED]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.REJECTED]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.FORBIDDEN]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.UNAVAILABLE]: DIAGNOSTIC_LEVELS.WARN,
  [CODES.INVALID_RESPONSE]: DIAGNOSTIC_LEVELS.ERROR,
};

function channelInspectFailure(
  sink: DiagnosticSink | undefined,
): ChannelInspectReport {
  const report = desktopDiagnostics({
    ...CHANNEL_INSPECT_DIAGNOSTICS,
    phases: Object.values(PHASES),
    codes: Object.values(CODES),
    sink,
  });
  return (phase, code) => report(phase, code, LEVELS[code]);
}
function refusalCode(status: number): ChannelInspectCode {
  if (status === BUYER_API.POLICY_CHANGED_STATUS) return CODES.POLICY_CHANGED;
  if (status === HTTP_STATUS.badRequest) return CODES.REJECTED;
  if (status === HTTP_STATUS.forbidden) return CODES.FORBIDDEN;
  return CODES.UNAVAILABLE;
}
function timedOut(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'TimeoutError'
  );
}

export async function inspectDesktopChannel(
  connection: { url: URL; token: string; policy: BuyerApiPolicy } | null,
  seller: BuyerSellerChoice,
  request: typeof fetch,
  current: () => boolean,
  sink?: DiagnosticSink,
): Promise<PaidChannelEligibility> {
  const report = channelInspectFailure(sink);
  const unverified: PaidChannelEligibility = {
    blocker: SESSION_CODES.STATUS_UNKNOWN,
    channelRemainingAtomic: null,
  };
  if (!connection) {
    report(PHASES.CONNECTION, CODES.NO_CONNECTION);
    return unverified;
  }
  if (!current()) {
    report(PHASES.CONNECTION, CODES.STALE_CONNECTION);
    return unverified;
  }
  let response: Response;
  try {
    response = await request(
      new URL(BUYER_API.CHANNEL_ELIGIBILITY_PATH, connection.url),
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs),
        headers: {
          authorization: 'Bearer ' + connection.token,
          'content-type': 'application/json',
          'if-match': '"' + connection.policy.policyId + '"',
        },
        body: JSON.stringify(seller),
      },
    );
  } catch (error) {
    report(
      PHASES.REQUEST,
      timedOut(error) ? CODES.TIMEOUT : CODES.REQUEST_FAILED,
    );
    return unverified;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    report(PHASES.RESPONSE, refusalCode(response.status));
    return unverified;
  }
  try {
    const eligibility = parsePaidChannelEligibility(await readJson(response));
    if (!current()) {
      report(PHASES.CONNECTION, CODES.STALE_CONNECTION);
      return unverified;
    }
    return eligibility;
  } catch (error) {
    if (timedOut(error)) report(PHASES.REQUEST, CODES.TIMEOUT);
    else report(PHASES.RESPONSE, CODES.INVALID_RESPONSE);
    return unverified;
  }
}
