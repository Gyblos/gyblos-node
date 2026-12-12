// Owns the collector's static rejection response, shared by the upload and stats routes. Request input
// is never echoed.
import type { Context } from 'hono';

import { errorResponse } from '@gyblos/worker/envelope';

import {
  COLLECTOR_ERRORS,
  COLLECTOR_HEADER_VALUES,
  COLLECTOR_HEADERS,
  type CollectorErrorCode,
} from './constants';
import { statusOf } from './errors';

export function rejection(context: Context, code: CollectorErrorCode) {
  return errorResponse(
    context,
    code,
    statusOf(code),
    code === COLLECTOR_ERRORS.RATE_LIMITED
      ? {
          name: COLLECTOR_HEADERS.RETRY_AFTER,
          value: COLLECTOR_HEADER_VALUES.RETRY_AFTER_SECONDS,
        }
      : undefined,
  );
}
