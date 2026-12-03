import type { IncomingMessage, ServerResponse } from 'node:http';

import { ROUTES } from '@gyblos/config';
import { BUYER_KEY_SELF } from '@gyblos/protocol/buyer-key-self';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { CHAT_ROUTES } from './constants';
import { gatewayDigest } from './gateway-limits';
import { gatewayCredential, gatewayRoute } from './gateway-request';
import {
  GATEWAY_DIAGNOSTICS as catalog,
  GATEWAY_CODES,
  GATEWAY_HEALTH,
  GATEWAY_STARTUP_CODES,
  type GatewayCode,
  type GatewayStartupCode,
} from './gateway/constants';

type Code =
  | GatewayCode
  | GatewayStartupCode
  | (typeof catalog.codes)[keyof typeof catalog.codes];
type Phase = (typeof catalog.phases)[keyof typeof catalog.phases];
type Report = (phase: Phase, code: Code, status?: number) => void;
const observation = Symbol('gateway-observation');
interface ObservedResponse extends ServerResponse {
  [observation]?: Report;
}
export interface GatewayDiagnosticOptions {
  diagnosticSink?: DiagnosticSink;
  operatorLine?: (line: string) => void;
}
function route(request: IncomingMessage) {
  switch (gatewayRoute(request)?.path) {
    case ROUTES.inference:
      return catalog.operations.chat;
    case CHAT_ROUTES.responses:
      return catalog.operations.responses;
    case CHAT_ROUTES.messages:
      return catalog.operations.messages;
    case CHAT_ROUTES.countTokens:
      return catalog.operations.tokens;
    case CHAT_ROUTES.models:
      return catalog.operations.models;
    case BUYER_KEY_SELF.PATH:
      return catalog.operations.key;
    default:
      return request.method === GATEWAY_HEALTH.method &&
        request.url?.split('?', 1)[0] === GATEWAY_HEALTH.path
        ? catalog.operations.health
        : catalog.operations.unknown;
  }
}
export function gatewayDiagnostics(options: GatewayDiagnosticOptions) {
  const phases = Object.values(catalog.phases);
  const codes = [
    ...Object.values(GATEWAY_CODES),
    ...Object.values(GATEWAY_STARTUP_CODES),
    ...Object.values(catalog.codes),
  ];
  function reporter(
    operation: (typeof catalog.operations)[keyof typeof catalog.operations],
    prefix?: string,
  ): Report {
    const diagnostic = createDiagnostics({
      component: catalog.component,
      operation,
      phases,
      codes,
      sink: options.diagnosticSink,
      level: DIAGNOSTIC_LEVELS.INFO,
    }).start();
    const started = performance.now();
    return (phase, code, status) => {
      try {
        const success =
          code === catalog.codes.started ||
          code === catalog.codes.stopped ||
          code === catalog.codes.forwarded;
        diagnostic.report({
          keyDigestPrefix: prefix,
          statusClass:
            status === undefined
              ? undefined
              : Math.floor(status / catalog.statusDivisor),
          phase,
          code,
          level: success ? DIAGNOSTIC_LEVELS.INFO : DIAGNOSTIC_LEVELS.WARN,
          outcome: success
            ? DIAGNOSTIC_OUTCOMES.SUCCESS
            : DIAGNOSTIC_OUTCOMES.FAILURE,
        });
        if (status !== undefined && operation !== catalog.operations.health) {
          const elapsed = Math.floor(
            (performance.now() - started) / catalog.timingBucketMs,
          );
          options.operatorLine?.(
            `${code} route=${operation} status=${Math.floor(status / catalog.statusDivisor)}xx elapsed_s=${elapsed} key=${prefix ?? '-'}`,
          );
        }
      } catch {
        return;
      }
    };
  }
  const lifecycle = reporter(catalog.operations.lifecycle);
  return {
    transport: (code: Code) => lifecycle(catalog.phases.transport, code),
    lifecycle: (code: Code) => lifecycle(catalog.phases.lifecycle, code),
    observe(request: IncomingMessage, response: ObservedResponse) {
      if (!options.diagnosticSink && !options.operatorLine) return;
      const key = gatewayCredential(request);
      response[observation] = reporter(
        route(request),
        key ? gatewayDigest(key).slice(0, catalog.prefixChars) : undefined,
      );
    },
  };
}
export function gatewayEvent(
  response: ObservedResponse,
  phase: Phase,
  code: Code,
  status?: number,
) {
  response[observation]?.(phase, code, status);
}
