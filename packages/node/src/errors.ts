// Typed node configuration and artifact errors; never includes input contents or credentials.
import type { EngineErrorCode } from '@gyblos/protocol/constants';
import { EngineError } from '@gyblos/protocol/engine';
import {
  PaymentSessionError,
  SESSION_CODES,
  type SessionCode,
} from '@gyblos/protocol/payment-session';

import type { ConfigurationSetting, NodeErrorCode } from './constants';

export interface NodeErrorContext {
  // Zero-based position of the config.toml [[offers]] entry the error is about.
  offer?: number;
  requiredLamports?: bigint;
  missingLamports?: bigint;
  // The underlying error, kept for debugging and never part of the message.
  cause?: unknown;
  setting?: ConfigurationSetting;
}
export class NodeError extends Error {
  // Declared only, so the field is absent when there is no offer.
  declare readonly offer?: number;
  declare readonly requiredLamports?: bigint;
  declare readonly missingLamports?: bigint;
  declare readonly setting?: ConfigurationSetting;
  constructor(
    readonly code: NodeErrorCode,
    context: NodeErrorContext = {},
  ) {
    super(
      context.setting === undefined ? code : `${code}: ${context.setting}`,
      context.cause === undefined ? {} : { cause: context.cause },
    );
    this.name = 'NodeError';
    if (context.setting !== undefined) this.setting = context.setting;
    if (context.requiredLamports !== undefined)
      this.requiredLamports = context.requiredLamports;
    if (context.missingLamports !== undefined)
      this.missingLamports = context.missingLamports;
    if (context.offer !== undefined) this.offer = context.offer;
  }
}

const STARTUP_SESSION_CODES: ReadonlySet<SessionCode> = new Set([
  SESSION_CODES.UNAVAILABLE,
  SESSION_CODES.UNVERIFIED,
  SESSION_CODES.BINDING,
  SESSION_CODES.INVALID,
]);

export type StartupErrorCode = NodeErrorCode | EngineErrorCode | SessionCode;

export const startupErrorCode = (
  error: unknown,
): StartupErrorCode | undefined =>
  error instanceof NodeError ||
  error instanceof EngineError ||
  (error instanceof PaymentSessionError &&
    STARTUP_SESSION_CODES.has(error.code))
    ? error.code
    : undefined;
