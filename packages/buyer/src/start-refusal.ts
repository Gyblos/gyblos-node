import type { HomeEnvironment } from '@gyblos/config/home';
import { BuyerInitError } from '@gyblos/node/buyer-init';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { startupErrorCode } from '@gyblos/node/errors';
import { ENGINE_ERROR_CODES, P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';

import { FREE_BUYER_STARTUP } from './constants';
import { FreeBuyerStartupError } from './startup-refusal';

const BUYER_START_DIAGNOSTICS = {
  component: 'buyer',
  operation: 'start',
  phase: 'start',
} as const;

function refusalCode(error: unknown) {
  if (error instanceof FreeBuyerStartupError) return error.reason;
  if (error instanceof BuyerInitError) return error.code;
  return startupErrorCode(error) ?? FREE_BUYER_STARTUP.UNKNOWN;
}

export async function recordStartRefusal(
  environment: HomeEnvironment,
  error: unknown,
): Promise<void> {
  const log = await openLocalDiagnostics(environment, P2P_ROLES.BUYER);
  const { component, operation, phase } = BUYER_START_DIAGNOSTICS;
  try {
    createDiagnostics({
      component,
      operation,
      phases: [phase],
      codes: [
        ...Object.values(FREE_BUYER_STARTUP),
        ...Object.values(NODE_ERROR_CODES),
        ...Object.values(BUYER_INIT_CODES),
        ...Object.values(ENGINE_ERROR_CODES),
        ...Object.values(SESSION_CODES),
      ],
      sink: log.write,
    })
      .start()
      .report({
        phase,
        code: refusalCode(error),
        level: DIAGNOSTIC_LEVELS.WARN,
      });
  } finally {
    await log.close();
  }
}
