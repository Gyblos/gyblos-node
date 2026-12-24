import { HTTP_STATUS } from '@gyblos/config';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import {
  BUYER_API,
  parseBuyerWalletBalance,
  parsePaidChannelEligibility,
  type BuyerApiPolicy,
  type BuyerSellerChoice,
  type BuyerWalletBalance,
  type PaidChannelEligibility,
} from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { desktopDiagnostics } from '../desktop-diagnostics';
import { BuyerResponseTooLarge, readJson } from '../x402-http';
import {
  BALANCE_WAIT_MS,
  CHANNEL_INSPECT_CODE_LEVELS,
  CHANNEL_INSPECT_DIAGNOSTICS,
} from './constants';

const CODES = CHANNEL_INSPECT_DIAGNOSTICS.codes;
const PHASES = CHANNEL_INSPECT_DIAGNOSTICS.phases;
type ChannelInspectCode = (typeof CODES)[keyof typeof CODES];
type ChannelInspectPhase = (typeof PHASES)[keyof typeof PHASES];
type ChannelInspectReport = (
  phase: ChannelInspectPhase,
  code: ChannelInspectCode,
) => void;

function channelInspectFailure(
  sink: DiagnosticSink | undefined,
): ChannelInspectReport {
  const report = desktopDiagnostics({
    ...CHANNEL_INSPECT_DIAGNOSTICS,
    phases: Object.values(PHASES),
    codes: Object.values(CODES),
    sink,
  });
  return (phase, code) =>
    report(phase, code, CHANNEL_INSPECT_CODE_LEVELS[code]);
}
function refusalCode(status: number): ChannelInspectCode {
  if (status === BUYER_API.POLICY_CHANGED_STATUS) return CODES.POLICY_CHANGED;
  if (status === HTTP_STATUS.badRequest) return CODES.REJECTED;
  if (status === HTTP_STATUS.unauthorized) return CODES.UNAUTHORIZED;
  if (status === HTTP_STATUS.forbidden) return CODES.FORBIDDEN;
  if (status === HTTP_STATUS.serviceUnavailable) return CODES.UNAVAILABLE;
  return CODES.UNEXPECTED_STATUS;
}
function timedOut(error: unknown) {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'TimeoutError'
  );
}
function bodyFailure(
  error: unknown,
): [ChannelInspectPhase, ChannelInspectCode] {
  if (timedOut(error)) return [PHASES.REQUEST, CODES.TIMEOUT];
  if (error instanceof SyntaxError || error instanceof BuyerResponseTooLarge)
    return [PHASES.RESPONSE, CODES.INVALID_RESPONSE];
  return [PHASES.REQUEST, CODES.REQUEST_FAILED];
}

export async function desktopWalletBalance(
  connection: { url: URL; token: string; policy: BuyerApiPolicy } | null,
  payer: string,
  request: typeof fetch,
): Promise<BuyerWalletBalance | null> {
  if (connection?.policy.payer !== payer) return null;
  try {
    const response = await request(
      new URL(BUYER_API.BALANCE_PATH, connection.url),
      {
        redirect: 'error',
        signal: AbortSignal.timeout(BALANCE_WAIT_MS),
        headers: {
          authorization: 'Bearer ' + connection.token,
          'if-match': '"' + connection.policy.policyId + '"',
        },
      },
    );
    return parseBuyerWalletBalance(await readJson(response));
  } catch {
    return null;
  }
}

export async function prepareDesktopChannel(
  connection: { url: URL; token: string; policy: BuyerApiPolicy } | null,
  seller: BuyerSellerChoice,
  request: typeof fetch,
  current: () => boolean,
): Promise<boolean> {
  if (!connection || !current()) return false;
  try {
    const response = await request(
      new URL(BUYER_API.CHANNEL_PREPARE_PATH, connection.url),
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
    await response.body?.cancel();
    return response.status === HTTP_STATUS.accepted;
  } catch {
    return false;
  }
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
          [BUYER_API.CHANNEL_PICKER_HEADER]: BUYER_API.CHANNEL_PICKER_VALUE,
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
  let answer: unknown;
  try {
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      report(PHASES.RESPONSE, refusalCode(response.status));
      return unverified;
    }
    if (!response.body) {
      report(PHASES.RESPONSE, CODES.INVALID_RESPONSE);
      return unverified;
    }
    answer = await readJson(response);
  } catch (error) {
    const [phase, code] = bodyFailure(error);
    report(phase, code);
    return unverified;
  }
  if (!current()) {
    report(PHASES.CONNECTION, CODES.STALE_CONNECTION);
    return unverified;
  }
  try {
    return parsePaidChannelEligibility(answer);
  } catch {
    report(PHASES.RESPONSE, CODES.INVALID_RESPONSE);
    return unverified;
  }
}
